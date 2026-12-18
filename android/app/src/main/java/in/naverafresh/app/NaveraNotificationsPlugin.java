package in.naverafresh.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The app's own notification helpers (Account → Notifications in public/index.html):
 * - status: are this app's notifications, and the "Order updates" channel, switched on in the phone's settings?
 * - openSettings: the phone's notification settings for this app, to turn them back on after they were blocked.
 * The channel itself is made in MainActivity, before any push can arrive.
 */
@CapacitorPlugin(name = "NaveraNotifications")
public class NaveraNotificationsPlugin extends Plugin {

    public static final String CHANNEL_ID = "navera_updates";

    /** The "Order updates" channel the server's pushes use. Safe to call again: Android keeps the customer's own settings. */
    public static void createChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL_ID, "Order updates", NotificationManager.IMPORTANCE_HIGH);
        channel.setDescription("When your paneer is prepared, on its way and delivered");
        manager.createNotificationChannel(channel);
    }

    @PluginMethod
    public void status(PluginCall call) {
        Context context = getContext();
        boolean enabled = NotificationManagerCompat.from(context).areNotificationsEnabled();
        boolean channel = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = context.getSystemService(NotificationManager.class);
            NotificationChannel c = manager == null ? null : manager.getNotificationChannel(CHANNEL_ID);
            channel = c == null || c.getImportance() != NotificationManager.IMPORTANCE_NONE;
        }
        JSObject result = new JSObject();
        result.put("enabled", enabled);
        result.put("channel", channel);
        call.resolve(result);
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        Context context = getContext();
        Intent intent;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.getPackageName());
        } else {
            intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + context.getPackageName()));
        }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            context.startActivity(intent);
        } catch (Exception e) { // a phone without that screen: the app's own settings page
            context.startActivity(
                new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + context.getPackageName())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            );
        }
        call.resolve();
    }
}
