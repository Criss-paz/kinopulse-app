package app.kinopulse.tv;

import android.app.Activity;
import android.app.PictureInPictureParams;
import android.app.UiModeManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.os.Build;
import android.util.Rational;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Ventana flotante del reproductor en el teléfono (picture-in-picture). La página dice cuándo hay una
 * película reproduciéndose en grande (setEnabled); si en ese momento se sale de la app con el botón o
 * el gesto de inicio, MainActivity la pasa a la ventana flotante. La página se entera por "change"
 * para esconder los controles, y "closed" cuando la ventana se cierra (entonces pausa). En la TV no.
 */
@CapacitorPlugin(name = "Pip")
public class PipPlugin extends Plugin {

    private static PipPlugin instance;
    private static volatile boolean enabled = false;

    @Override
    public void load() {
        instance = this;
    }

    static boolean supported(Activity a) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
        if (!a.getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)) return false;
        UiModeManager ui = (UiModeManager) a.getSystemService(Context.UI_MODE_SERVICE);
        return ui == null || ui.getCurrentModeType() != Configuration.UI_MODE_TYPE_TELEVISION;
    }

    static PictureInPictureParams params(boolean auto) {
        PictureInPictureParams.Builder b = new PictureInPictureParams.Builder().setAspectRatio(new Rational(16, 9));
        // Android 12+: con navegación por gestos entra sola al deslizar a inicio, sin esperar a onUserLeaveHint.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) b.setAutoEnterEnabled(auto);
        return b.build();
    }

    /** From MainActivity.onUserLeaveHint: the viewer is leaving the app. */
    static void enterIfPlaying(Activity a) {
        if (!enabled || !supported(a)) return;
        try {
            a.enterPictureInPictureMode(params(true));
        } catch (Exception ignored) {
            // Some devices refuse it (disabled in settings): the app just goes to the background.
        }
    }

    static void notifyChange(boolean on, boolean closed) {
        if (instance == null) return;
        JSObject data = new JSObject();
        data.put("on", on);
        data.put("closed", closed);
        instance.notifyListeners("change", data);
    }

    @PluginMethod
    public void setEnabled(PluginCall call) {
        enabled = Boolean.TRUE.equals(call.getBoolean("on", false));
        Activity a = getActivity();
        if (supported(a)) a.runOnUiThread(() -> {
            try {
                a.setPictureInPictureParams(params(enabled));
            } catch (Exception ignored) {
                // Not allowed on this device: nothing to set.
            }
        });
        call.resolve();
    }
}
