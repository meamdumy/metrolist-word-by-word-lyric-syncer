package io.github.meamdumy.lyricfetcher;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

/** Holds the app awake while a song is being worked on, and says so in a quiet notification. */
public class WorkService extends Service {
    private static boolean running = false;
    private PowerManager.WakeLock awake;

    private static Notification.Builder note(Context c, String channel) {
        NotificationManager m = c.getSystemService(NotificationManager.class);
        m.createNotificationChannel(new NotificationChannel("work", c.getString(R.string.channel_work), NotificationManager.IMPORTANCE_LOW));
        m.createNotificationChannel(new NotificationChannel("done", c.getString(R.string.channel_done), NotificationManager.IMPORTANCE_DEFAULT));
        PendingIntent open = PendingIntent.getActivity(c, 0, new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(c, channel).setSmallIcon(R.drawable.note).setContentIntent(open);
    }

    static void say(Context c, String text) {
        if (running) c.getSystemService(NotificationManager.class).notify(1, note(c, "work").setContentTitle(text).setOngoing(true).build());
    }

    static void done(Context c, String title, String text) {
        c.getSystemService(NotificationManager.class).notify(2, note(c, "done").setContentTitle(title).setContentText(text).setAutoCancel(true).build());
    }

    @Override
    public int onStartCommand(Intent i, int flags, int id) {
        Notification n = note(this, "work").setContentTitle(getString(R.string.working)).setOngoing(true).build();
        if (Build.VERSION.SDK_INT >= 29) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC); else startForeground(1, n);
        running = true;
        if (awake == null) {
            awake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "lyrics:work");
            awake.acquire(60 * 60 * 1000L);
        }
        return START_NOT_STICKY;
    }

    @Override
    public void onTimeout(int id, int type) { stopSelf(); }

    @Override
    public void onDestroy() {
        running = false;
        if (awake != null && awake.isHeld()) awake.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent i) { return null; }
}
