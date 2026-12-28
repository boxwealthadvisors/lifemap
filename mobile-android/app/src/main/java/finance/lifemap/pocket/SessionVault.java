package finance.lifemap.pocket;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

/** Session tokens, encrypted with a non-exportable Android Keystore key. Plain text is never written to disk. */
final class SessionVault {
  private static final String ALIAS="lifemap.session.v1";
  private static final java.util.List<String> NAMES=Arrays.asList("authToken","adminToken");
  private final SharedPreferences store;
  SessionVault(Context c){store=c.getSharedPreferences("session",Context.MODE_PRIVATE);}

  private static SecretKey key() throws Exception {
    KeyStore ks=KeyStore.getInstance("AndroidKeyStore");
    ks.load(null);
    SecretKey k=(SecretKey)ks.getKey(ALIAS,null);
    if(k!=null) return k;
    KeyGenerator g=KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore");
    g.init(new KeyGenParameterSpec.Builder(ALIAS,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256).build());
    return g.generateKey();
  }
  private static Cipher cipher(int mode,String name,byte[] iv) throws Exception {
    Cipher c=Cipher.getInstance("AES/GCM/NoPadding");
    if(iv==null) c.init(mode,key()); else c.init(mode,key(),new GCMParameterSpec(128,iv));
    c.updateAAD(name.getBytes(StandardCharsets.UTF_8));
    return c;
  }
  synchronized String readAll(){
    JSONObject out=new JSONObject();
    for(String name:NAMES){
      String saved=store.getString(name,null);
      if(saved==null) continue;
      try {
        String[] p=saved.split(":");
        out.put(name,new String(cipher(Cipher.DECRYPT_MODE,name,Base64.decode(p[0],Base64.NO_WRAP))
            .doFinal(Base64.decode(p[1],Base64.NO_WRAP)),StandardCharsets.UTF_8));
      } catch(Exception e){
        // Restored to another device, tampered with, or the key is gone: ask for a fresh sign-in.
        store.edit().remove(name).commit();
      }
    }
    return out.toString();
  }
  synchronized boolean write(String name,String value){
    if(!NAMES.contains(name)) return false;
    if(value==null || value.isEmpty()) return store.edit().remove(name).commit();
    if(value.length()>8192) return false;
    try {
      Cipher c=cipher(Cipher.ENCRYPT_MODE,name,null);
      byte[] sealed=c.doFinal(value.getBytes(StandardCharsets.UTF_8));
      return store.edit().putString(name,Base64.encodeToString(c.getIV(),Base64.NO_WRAP)+":"+Base64.encodeToString(sealed,Base64.NO_WRAP)).commit();
    } catch(Exception e){
      store.edit().remove(name).commit();
      return false;
    }
  }
}
