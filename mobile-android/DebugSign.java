import com.android.apksig.ApkSigner;
import com.android.apksig.ApkVerifier;
import java.io.*;
import java.security.*;
import java.security.cert.X509Certificate;
import java.util.List;
public class DebugSign {
 public static void main(String[] a)throws Exception {
   char[] pass="android".toCharArray();
   KeyStore store=KeyStore.getInstance(new File(a[0]),pass);
   String alias="androiddebugkey";
   var config=new ApkSigner.SignerConfig.Builder("LifeMapDebug",(PrivateKey)store.getKey(alias,pass),List.of((X509Certificate)store.getCertificate(alias))).build();
   File apk=new File(a[2]);
   new ApkSigner.Builder(List.of(config)).setMinSdkVersion(26).setInputApk(new File(a[1])).setOutputApk(apk).setV1SigningEnabled(false).setV2SigningEnabled(true).setV3SigningEnabled(true).setV4SigningEnabled(false).build().sign();
   var result=new ApkVerifier.Builder(apk).setMinCheckedPlatformVersion(26).build().verify();
   if(!result.isVerified()) throw new Exception(result.getErrors().toString());
   System.out.println("Verified v2="+result.isVerifiedUsingV2Scheme()+" v3="+result.isVerifiedUsingV3Scheme());
 }
}
