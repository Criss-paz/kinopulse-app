package app.kinopulse.tv;

import android.app.UiModeManager;
import android.content.Context;
import android.content.pm.ActivityInfo;
import android.content.res.Configuration;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Pantalla completa del reproductor en el teléfono. El WebView no deja que la página entre en pantalla
 * completa ni que gire sola (requestFullscreen y screen.orientation.lock no hacen nada ahí), así que el
 * giro lo pide la app: horizontal con el sensor (se puede voltear a cualquiera de los dos lados) y, al
 * salir, libre otra vez. En la TV no se toca: siempre está en horizontal.
 */
@CapacitorPlugin(name = "Orientation")
public class OrientationPlugin extends Plugin {

    private boolean isTv() {
        UiModeManager ui = (UiModeManager) getContext().getSystemService(Context.UI_MODE_SERVICE);
        return ui != null && ui.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION;
    }

    private void set(PluginCall call, int orientation) {
        if (!isTv()) getActivity().runOnUiThread(() -> getActivity().setRequestedOrientation(orientation));
        call.resolve();
    }

    @PluginMethod
    public void landscape(PluginCall call) {
        set(call, ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
    }

    @PluginMethod
    public void free(PluginCall call) {
        set(call, ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
    }
}
