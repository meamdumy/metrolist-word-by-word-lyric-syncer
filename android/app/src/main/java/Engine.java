package io.github.meamdumy.lyricfetcher;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OnnxTensorLike;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtException;
import ai.onnxruntime.OrtSession;
import ai.onnxruntime.TensorInfo;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.util.HashMap;
import java.util.Map;

/**
 * Runs the voice models outside the browser. A web view may use 4 GB and one core; this may use what the phone has.
 * The page prepares the numbers and puts the results back together, exactly as it does in a browser.
 */
public class Engine {
    private OrtSession session;
    private String open = "";

    /** Cores worth using: most of them, leaving the phone usable; half when asked to go easy. */
    private static int threads(boolean gentle) {
        int n = Runtime.getRuntime().availableProcessors();
        return Math.max(1, gentle ? n / 2 : Math.min(6, n > 4 ? n - 2 : n));
    }

    public synchronized void load(String file, boolean plain, boolean gentle) throws OrtException {
        String key = file + plain + gentle;
        if (key.equals(open)) return;
        close();
        OrtEnvironment.getEnvironment().setTelemetry(false);                                  // nothing about what people do leaves the phone
        try (OrtSession.SessionOptions o = new OrtSession.SessionOptions()) {
            o.setIntraOpNumThreads(threads(gentle));
            o.setOptimizationLevel(plain ? OrtSession.SessionOptions.OptLevel.NO_OPT : OrtSession.SessionOptions.OptLevel.ALL_OPT);
            o.setMemoryPatternOptimization(false);
            o.setCPUArenaAllocator(false);                                                    // give memory back between steps
            session = OrtEnvironment.getEnvironment().createSession(file, o);
        }
        open = key;
    }

    /**
     * One step. in: 32-bit floats for the model's only input, little-endian. want: output names; from/to: which stretch of each.
     * Returns the stretches one after another; dims gets each output's shape.
     */
    public synchronized byte[] run(byte[] in, long[] shape, String[] want, int[] from, int[] to, long[][] dims) throws OrtException {
        if (session == null) throw new IllegalStateException("No model is open.");
        ByteBuffer direct = ByteBuffer.allocateDirect(in.length).order(ByteOrder.LITTLE_ENDIAN);
        direct.put(in).rewind();
        Map<String, OnnxTensorLike> feed = new HashMap<>();
        try (OnnxTensor x = OnnxTensor.createTensor(OrtEnvironment.getEnvironment(), direct.asFloatBuffer(), shape)) {
            feed.put(session.getInputNames().iterator().next(), x);
            try (OrtSession.Result r = session.run(feed)) {
                FloatBuffer[] parts = new FloatBuffer[want.length];
                int total = 0;
                for (int i = 0; i < want.length; i++) {
                    OnnxTensor t = (OnnxTensor) ("*".equals(want[i]) ? java.util.Optional.of(r.get(0)) : r.get(want[i])).orElseThrow(() -> new IllegalStateException("The model gave no such output."));
                    dims[i] = ((TensorInfo) t.getInfo()).getShape();
                    parts[i] = t.getFloatBuffer();
                    if (to[i] > 0) { parts[i].limit(to[i]); parts[i].position(from[i]); }
                    total += parts[i].remaining();
                }
                ByteBuffer out = ByteBuffer.allocate(total * 4).order(ByteOrder.LITTLE_ENDIAN);
                FloatBuffer f = out.asFloatBuffer();
                for (FloatBuffer p : parts) f.put(p);
                return out.array();
            }
        }
    }

    public synchronized void close() throws OrtException {
        open = "";
        if (session != null) { session.close(); session = null; }
    }

    public int cores() { return threads(false); }
}
