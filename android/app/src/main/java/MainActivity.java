package io.github.meamdumy.lyricfetcher;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.AssetManager;
import android.database.Cursor;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;

import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Locale;

/** Shows the Whisper Lyric Fetcher page, served on this phone by the same helper that computers use. */
public class MainActivity extends Activity {
    private static final int PICK = 1;
    private static final String PAGE = "http://127.0.0.1:47823/";
    private static boolean serving = false;
    /** Only this app's page knows it, so no other app on the phone can use the engine. */
    private static final String KEY = new java.math.BigInteger(160, new java.security.SecureRandom()).toString(36);

    private FrameLayout root;
    private WebView web;
    private ValueCallback<Uri[]> picking;
    private boolean ready = false;
    private Intent waiting;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.page));
        root.setOnApplyWindowInsetsListener((v, insets) -> { inset(insets); return insets; });
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
        if (saved == null) waiting = getIntent();
        if (Build.VERSION.SDK_INT >= 33) getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0, this::back);
        new Thread(this::serve).start();
    }

    private void inset(WindowInsets insets) {
        if (Build.VERSION.SDK_INT >= 30) {
            Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            root.setPadding(i.left, i.top, i.right, i.bottom);
        } else {
            root.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(), insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
        }
    }

    /** Unpack the page, start the helper, then show it. */
    private void serve() {
        try {
            synchronized (MainActivity.class) {
                if (!serving) {
                    File site = new File(getFilesDir(), "site"), mark = new File(site, ".version");
                    String version = getPackageManager().getPackageInfo(getPackageName(), 0).lastUpdateTime + "";
                    if (!mark.exists() || !version.equals(new String(Files.readAllBytes(mark.toPath()), StandardCharsets.UTF_8))) {
                        wipe(site);
                        unpack(getAssets(), "site", site);
                        Files.write(mark.toPath(), version.getBytes(StandardCharsets.UTF_8));
                    }
                    wipe(new File(site, "shared"));
                    if (!Python.isStarted()) Python.start(new AndroidPlatform(getApplicationContext()));
                    String engine = getApplicationInfo().nativeLibraryDir + "/libqjs.so";
                    Python.getInstance().getModule("youtube_audio_helper").callAttr("serve", site.getPath(), 47823, new File(engine).exists() ? engine : null, new File(getFilesDir(), "updates").getPath(), new Engine(), new File(getFilesDir(), "engine").getPath(), KEY);
                    serving = true;
                }
            }
            runOnUiThread(this::show);
        } catch (Exception e) {
            runOnUiThread(() -> {
                TextView t = new TextView(this);
                t.setPadding(64, 160, 64, 64);
                t.setTextSize(18);
                t.setText(getString(R.string.cant_start, e.getMessage()));
                root.addView(t);
            });
        }
    }

    private static void wipe(File f) {
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) wipe(k);
        f.delete();
    }

    private static void unpack(AssetManager am, String from, File to) throws IOException {
        String[] names = am.list(from);
        if (names == null || names.length == 0) {
            try (InputStream in = am.open(from); OutputStream out = new FileOutputStream(to)) { pour(in, out); }
            return;
        }
        if (!to.isDirectory() && !to.mkdirs()) throw new IOException("There isn't enough free space.");
        for (String n : names) unpack(am, from + "/" + n, new File(to, n));
    }

    private static void pour(InputStream in, OutputStream out) throws IOException {
        byte[] b = new byte[65536];
        for (int n; (n = in.read(b)) > 0; ) out.write(b, 0, n);
    }

    private void show() {
        if (isDestroyed()) return;
        if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) WebView.setWebContentsDebuggingEnabled(true);
        web = new WebView(this);
        web.setBackgroundColor(Color.TRANSPARENT);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setTextZoom((int) (100 * getResources().getConfiguration().fontScale));
        web.addJavascriptInterface(new Bridge(), "wlfApp");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                if (r.getUrl().toString().startsWith(PAGE)) return false;
                outside(r.getUrl());                          // only the app's own page opens in here
                return true;
            }

            @Override
            public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
                root.removeView(web);                         // out of memory: start the page again, songs are saved
                web.destroy();
                ready = false;
                show();
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> done, FileChooserParams p) {
                if (picking != null) picking.onReceiveValue(null);
                picking = done;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                        .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE)
                        .putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"audio/*", "video/*", "text/*", "application/x-subrip", "application/octet-stream"});
                try {
                    startActivityForResult(i, PICK);
                } catch (ActivityNotFoundException e) {
                    picking = null;
                    return false;
                }
                return true;
            }
        });
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        web.loadUrl(PAGE);
    }

    private void outside(Uri u) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (ActivityNotFoundException ignored) { /* no browser */ }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code != PICK || picking == null) return;
        Uri[] got = null;
        if (result == RESULT_OK && data != null) {
            ClipData c = data.getClipData();
            if (c != null) {
                got = new Uri[c.getItemCount()];
                for (int i = 0; i < got.length; i++) got[i] = c.getItemAt(i).getUri();
            } else if (data.getData() != null) got = new Uri[]{data.getData()};
        }
        picking.onReceiveValue(got);
        picking = null;
    }

    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        waiting = i;
        if (ready) take();
    }

    /** Something shared from another app: a link, some text, or a song. */
    private void take() {
        Intent i = waiting;
        waiting = null;
        if (i == null || i.getAction() == null) return;
        Uri file = Intent.ACTION_VIEW.equals(i.getAction()) ? i.getData() : Intent.ACTION_SEND.equals(i.getAction()) ? extra(i) : null;
        if (file != null && "content".equals(file.getScheme())) {
            String type = getContentResolver().getType(file);
            new Thread(() -> {
                try (InputStream in = getContentResolver().openInputStream(file)) {
                    File to = new File(getFilesDir(), "site/shared");
                    to.mkdirs();
                    File f = new File(to, "s" + System.currentTimeMillis() + ".bin");
                    try (OutputStream out = new FileOutputStream(f)) { pour(in, out); }
                    call("wlfFile", "/shared/" + f.getName(), nameOf(file), type == null ? "" : type);
                } catch (IOException | RuntimeException e) {
                    call("wlfOpen", "");
                }
            }).start();
        } else if (Intent.ACTION_SEND.equals(i.getAction())) {
            String text = i.getStringExtra(Intent.EXTRA_TEXT);
            if (text != null) call("wlfOpen", text);
        }
    }

    @SuppressWarnings("deprecation")
    private static Uri extra(Intent i) { return i.getParcelableExtra(Intent.EXTRA_STREAM); }

    private String nameOf(Uri u) {
        try (Cursor c = getContentResolver().query(u, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst() && c.getString(0) != null) return c.getString(0);
        }
        return "song";
    }

    private void call(String fn, String... args) {
        StringBuilder b = new StringBuilder("window.").append(fn).append("(");
        for (int i = 0; i < args.length; i++) b.append(i > 0 ? "," : "").append(JSONObject.quote(args[i]));
        runOnUiThread(() -> { if (web != null) web.evaluateJavascript(b.append(")").toString(), null); });
    }

    private void back() {
        if (web == null) { finish(); return; }
        web.evaluateJavascript("window.wlfBack ? wlfBack() : false", r -> { if (!"true".equals(r)) moveTaskToBack(true); });
    }

    /** Android 12 and older; newer ones use the callback registered in onCreate. */
    @Override
    @SuppressLint("GestureBackNavigation")
    @SuppressWarnings("deprecation")
    public void onBackPressed() { back(); }

    /** What the page can ask the phone to do. Only the app's own page is ever loaded, so only it can. */
    private class Bridge {
        @JavascriptInterface
        public void ready() { runOnUiThread(() -> { ready = true; take(); }); }

        @JavascriptInterface
        public boolean save(String name, String text) {
            if (Build.VERSION.SDK_INT < 29) return false;
            ContentValues v = new ContentValues();
            v.put(MediaStore.Downloads.DISPLAY_NAME, name);
            v.put(MediaStore.Downloads.MIME_TYPE, name.toLowerCase(Locale.ROOT).endsWith(".txt") ? "text/plain" : "application/octet-stream");
            v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            try {
                Uri u = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (u == null) return false;
                try (OutputStream out = getContentResolver().openOutputStream(u)) { out.write(text.getBytes(StandardCharsets.UTF_8)); }
                return true;
            } catch (IOException | RuntimeException e) { return false; }
        }

        @JavascriptInterface
        public void share(String name, String text) {
            startActivity(Intent.createChooser(new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_SUBJECT, name).putExtra(Intent.EXTRA_TEXT, text), null));
        }

        @JavascriptInterface
        public void keepAwake(boolean yes) {
            runOnUiThread(() -> {
                if (yes && Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 2);
                Intent i = new Intent(MainActivity.this, WorkService.class);
                try { if (yes) startForegroundService(i); else stopService(i); } catch (RuntimeException ignored) { /* already in the background */ }
            });
        }

        @JavascriptInterface
        public void progress(String text) { WorkService.say(MainActivity.this, text); }

        @JavascriptInterface
        public void tell(String title, String text) { WorkService.done(MainActivity.this, title, text); }

        @JavascriptInterface
        public String engineKey() { return KEY; }

        @JavascriptInterface
        public void openInBrowser() { keepAwake(true); runOnUiThread(() -> outside(Uri.parse(PAGE))); }

        @JavascriptInterface
        public void colours(String page, boolean dark) {
            runOnUiThread(() -> {
                root.setBackgroundColor(Color.parseColor(page));
                if (Build.VERSION.SDK_INT >= 30) {
                    int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                    WindowInsetsController c = getWindow().getInsetsController();
                    if (c != null) c.setSystemBarsAppearance(dark ? 0 : light, light);
                }
            });
        }
    }
}
