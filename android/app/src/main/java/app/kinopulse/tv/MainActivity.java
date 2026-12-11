package app.kinopulse.tv;

import android.app.UiModeManager;
import android.content.Context;
import android.content.pm.ActivityInfo;
import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ApkInstallerPlugin.class);
        registerPlugin(OrientationPlugin.class);
        registerPlugin(PipPlugin.class);
        super.onCreate(savedInstanceState);
        UiModeManager ui = (UiModeManager) getSystemService(Context.UI_MODE_SERVICE);
        boolean isTv = ui != null && ui.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION;
        // TVs are always landscape; phones and tablets rotate freely.
        setRequestedOrientation(isTv ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        // D-pad focus must start inside the WebView, not on the native container.
        bridge.getWebView().setFocusable(true);
        bridge.getWebView().requestFocus();
        hideSystemBars();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    // Saliendo de la app con una película en marcha: ventana flotante (ver PipPlugin).
    @Override
    public void onUserLeaveHint() {
        super.onUserLeaveHint();
        PipPlugin.enterIfPlaying(this);
    }

    @Override
    public void onPictureInPictureModeChanged(boolean on, Configuration newConfig) {
        super.onPictureInPictureModeChanged(on, newConfig);
        PipPlugin.notifyChange(on, false);
    }

    // Closing the floating window stops the activity while it is still in picture-in-picture.
    @Override
    public void onStop() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode()) PipPlugin.notifyChange(false, true);
        super.onStop();
    }

    private void hideSystemBars() {
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        WindowInsetsControllerCompat c = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        c.hide(WindowInsetsCompat.Type.systemBars());
        c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
    }
}
