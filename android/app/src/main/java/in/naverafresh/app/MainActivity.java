package in.naverafresh.app;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(NaveraNotificationsPlugin.class); // before super.onCreate, so the web page can use it
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        NaveraNotificationsPlugin.createChannel(this); // "Order updates" (navera_updates), ready before the first push
    }
}
