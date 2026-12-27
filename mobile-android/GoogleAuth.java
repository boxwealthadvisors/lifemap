package finance.lifemap.pocket;

import android.app.Activity;
import android.os.CancellationSignal;
import android.util.Base64;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.NoCredentialException;
import com.google.android.libraries.identity.googleid.GetGoogleIdOption;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

// Official Credential Manager Sign in with Google. The ID token audience is the web/server client ID.
final class GoogleAuth {
  interface Done { void finish(String credential, String error); }

  private final Activity activity;
  private final CredentialManager credentialManager;
  private CancellationSignal signal;
  private String nonce, serverClientId;
  private Done done;
  private int generation;

  GoogleAuth(Activity activity) {
    this.activity = activity;
    this.credentialManager = CredentialManager.create(activity);
  }

  boolean busy() { return done != null; }

  void start(String nonce, String serverClientId, Done done) {
    cancel("Google sign-in was interrupted");
    if (nonce == null || !nonce.matches("[a-f0-9]{64}") || serverClientId == null || serverClientId.isEmpty()) {
      done.finish(null, "Google sign-in is not configured");
      return;
    }
    this.nonce = nonce;
    this.serverClientId = serverClientId;
    this.done = done;
    this.signal = new CancellationSignal();
    final int started = ++generation;
    requestButtonPicker(started);
  }

  void cancel(String error) {
    generation++;
    if (signal != null) {
      signal.cancel();
      signal = null;
    }
    Done callback = done;
    done = null;
    nonce = serverClientId = null;
    if (callback != null) callback.finish(null, error);
  }

  // Button flow: Google account picker for an explicit Continue with Google tap.
  private void requestButtonPicker(int started) {
    GetSignInWithGoogleOption option = new GetSignInWithGoogleOption.Builder(serverClientId)
        .setNonce(nonce)
        .build();
    request(option, started, () -> requestAccountSheet(started, true));
  }

  // Bottom sheet / account picker. Authorized accounts first, then every Google account on the device.
  private void requestAccountSheet(int started, boolean authorizedOnly) {
    GetGoogleIdOption option = new GetGoogleIdOption.Builder()
        .setFilterByAuthorizedAccounts(authorizedOnly)
        .setServerClientId(serverClientId)
        .setAutoSelectEnabled(false)
        .setNonce(nonce)
        .build();
    request(option, started, authorizedOnly ? () -> requestAccountSheet(started, false) : null);
  }

  private void request(androidx.credentials.CredentialOption option, int started, Runnable fallback) {
    if (done == null || started != generation) return;
    GetCredentialRequest request = new GetCredentialRequest.Builder()
        .addCredentialOption(option)
        .build();
    credentialManager.getCredentialAsync(
        activity,
        request,
        signal,
        activity::runOnUiThread,
        new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
          @Override public void onResult(GetCredentialResponse result) {
            if (started != generation) return;
            finishCredential(result);
          }
          @Override public void onError(GetCredentialException error) {
            if (started != generation) return;
            if (error instanceof GetCredentialCancellationException) {
              cancel("Google sign-in was cancelled");
              return;
            }
            if (fallback != null && error instanceof NoCredentialException) {
              fallback.run();
              return;
            }
            cancel(safeError(error));
          }
        });
  }

  private void finishCredential(GetCredentialResponse result) {
    try {
      Credential credential = result.getCredential();
      if (!(credential instanceof CustomCredential)
          || !GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
        cancel("Google sign-in could not be verified");
        return;
      }
      GoogleIdTokenCredential google = GoogleIdTokenCredential.createFrom(((CustomCredential) credential).getData());
      String idToken = google.getIdToken();
      if (idToken == null || idToken.isEmpty() || !nonceMatches(idToken, nonce)) {
        cancel("Google sign-in could not be verified");
        return;
      }
      Done callback = done;
      done = null;
      nonce = serverClientId = null;
      signal = null;
      if (callback != null) callback.finish(idToken, null);
    } catch (Exception e) {
      cancel("Google sign-in could not be verified");
    }
  }

  private static boolean nonceMatches(String idToken, String expected) {
    try {
      String[] parts = idToken.split("\\.");
      if (parts.length < 2 || expected == null) return false;
      String body64 = parts[1];
      int pad = body64.length() % 4;
      if (pad > 0) body64 = body64 + "====".substring(pad);
      JSONObject payload = new JSONObject(new String(Base64.decode(body64, Base64.URL_SAFE | Base64.NO_WRAP), StandardCharsets.UTF_8));
      return expected.equals(payload.optString("nonce"));
    } catch (Exception e) {
      return false;
    }
  }

  private static String safeError(GetCredentialException error) {
    if (error instanceof NoCredentialException) {
      return "No Google account is available on this phone. Use email and password.";
    }
    return "Google sign-in is unavailable. Use email and password.";
  }
}
