package finance.lifemap.pocket;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.res.Configuration;
import android.graphics.Insets;
import android.net.Uri;
import android.os.*;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;

public final class MainActivity extends Activity {
  private static final String HOST=BuildConfig.WEB_HOST;
  private static final int MIN_WEBVIEW=100, SAVE_FILE=7;
  private FrameLayout frame;
  private WebView web;
  private WebView reader; // Privacy notice or terms opened over a form
  private LinearLayout readerBox;
  private SessionVault vault;
  private GoogleAuth google;
  private volatile float fontScale=1;
  private String pendingText;

  private static boolean ownPage(Uri u) {
    return "https".equals(u.getScheme()) && HOST.equals(u.getEncodedAuthority());
  }
  private static boolean api(Uri u) {
    return (u.getScheme()+"://"+u.getEncodedAuthority()).equals(BuildConfig.API_ORIGIN) && u.getPath()!=null && u.getPath().startsWith("/api/");
  }
  private static WebResourceResponse missing(){
    return new WebResourceResponse("text/plain","utf-8",404,"Unavailable",
        Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
  }

  // The bundled SPA owns this app's isolated origin. Never fetch HTML or scripts remotely.
  private final class LocalClient extends WebViewClient {
    @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
      Uri u=r.getUrl();
      if(ownPage(u)) return false;
      if(r.isForMainFrame() && r.hasGesture() && Arrays.asList("https","mailto","tel").contains(u.getScheme())) openOutside(u);
      return true;
    }
    @Override public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest r) {
      Uri u=r.getUrl();
      if(api(u) && !r.isForMainFrame()) return null;
      if(!ownPage(u) || !"GET".equals(r.getMethod()) || u.getPath()==null) return missing();
      String file=r.isForMainFrame() ? "index.html" : u.getPath().replaceFirst("^/","");
      if(!file.equals("index.html") && !file.matches("assets/[a-zA-Z0-9_.-]+")) return missing();
      String type=file.endsWith(".js")?"application/javascript":file.endsWith(".css")?"text/css":
        file.endsWith(".html")?"text/html":MimeTypeMap.getSingleton().getMimeTypeFromExtension(MimeTypeMap.getFileExtensionFromUrl(file));
      if(type==null)return missing();
      Map<String,String> h=new HashMap<>();
      h.put("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src "+BuildConfig.API_ORIGIN+"; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
      h.put("Cache-Control","no-store");
      h.put("X-Content-Type-Options","nosniff");
      h.put("Referrer-Policy","no-referrer");
      try { return new WebResourceResponse(type,type.startsWith("image")?null:"UTF-8",200,"OK",h,getAssets().open(file)); }
      catch(IOException e){return missing();}
    }
    // The notice has its own link home. In the reader, that means "go back to what I was doing".
    @Override public void doUpdateVisitedHistory(WebView v,String url,boolean reload){
      String path=Uri.parse(url).getPath();
      if(v==reader && ownPage(Uri.parse(url)) && !"/privacy".equals(path) && !"/terms".equals(path)) v.post(MainActivity.this::closeReader);
    }
    @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
      if(v==reader) closeReader();
      else { frame.removeView(v); v.destroy(); web=null; startWeb(null); }
      return true;
    }
  }

  // The only object page scripts can reach. The page is always the bundled one: remote navigation, frames and scripts are blocked above.
  private final class Bridge {
    @JavascriptInterface public String read(){return vault.readAll();}
    @JavascriptInterface public boolean write(String name,String value){return vault.write(name,value);}
    @JavascriptInterface public float fontScale(){return fontScale;}
    @JavascriptInterface public boolean qa(){return BuildConfig.QA;}
    @JavascriptInterface public void googleSignIn(String nonce,String clientId){
      runOnUiThread(()->google.start(nonce,clientId,(credential,error)->{
        if(web==null) return;
        String payload=credential!=null
          ? "{credential:"+org.json.JSONObject.quote(credential)+"}"
          : "{error:"+org.json.JSONObject.quote(error==null?"Google sign-in was cancelled":error)+"}";
        web.evaluateJavascript("window.dispatchEvent(new CustomEvent('lifemap-google',{detail:"+payload+"}))",null);
      }));
    }
    @JavascriptInterface public void saveFile(String name,String type,String text){
      if(name==null || text==null || text.length()>8_000_000) return;
      runOnUiThread(()->{
        pendingText=text;
        try {
          startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
              .setType("text/csv".equals(type)?"text/csv":"text/plain").putExtra(Intent.EXTRA_TITLE,name.replaceAll("[^a-zA-Z0-9_. -]","_")),SAVE_FILE);
        } catch(ActivityNotFoundException e){pendingText=null;say("No app on this phone can save files");}
      });
    }
  }
  @Override protected void onActivityResult(int request,int result,Intent data){
    if(request!=SAVE_FILE) return;
    String text=pendingText;
    pendingText=null;
    if(result!=RESULT_OK || data==null || data.getData()==null) return;
    if(text==null){say("The export was interrupted. Please try again.");return;}
    try(OutputStream out=getContentResolver().openOutputStream(data.getData(),"wt")){
      out.write(text.getBytes(StandardCharsets.UTF_8));
      say("File saved");
    } catch(Exception e){say("The file could not be saved");}
  }
  private void say(String s){Toast.makeText(this,s,Toast.LENGTH_LONG).show();}
  private void openOutside(Uri u){
    try { startActivity(new Intent("https".equals(u.getScheme())?Intent.ACTION_VIEW:"tel".equals(u.getScheme())?Intent.ACTION_DIAL:Intent.ACTION_SENDTO,u)); }
    catch(ActivityNotFoundException e){say("No app on this phone can open that link");}
  }

  @Override protected void onCreate(Bundle state) {
    super.onCreate(state);
    if(!BuildConfig.QA) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
    vault=new SessionVault(this);
    google=new GoogleAuth(this);
    frame=new FrameLayout(this);
    frame.setBackgroundColor(0xff092758);
    if(Build.VERSION.SDK_INT>=30){
      getWindow().setDecorFitsSystemWindows(false);
      frame.setOnApplyWindowInsetsListener((v,in)->{
        Insets bars=in.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout()|WindowInsets.Type.ime());
        v.setPadding(bars.left,bars.top,bars.right,bars.bottom);
        return WindowInsets.CONSUMED;
      });
    }
    setContentView(frame);
    // Navy bars need white system icons; Android 15 otherwise adds its own grey scrim and dark buttons.
    if(Build.VERSION.SDK_INT>=29) getWindow().setNavigationBarContrastEnforced(false);
    if(Build.VERSION.SDK_INT>=30) getWindow().getInsetsController().setSystemBarsAppearance(0,
      WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS|WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
    if(Build.VERSION.SDK_INT>=33) getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0,this::back);
    if(webViewVersion()<MIN_WEBVIEW) askForWebViewUpdate(); else startWeb(state);
  }
  private static int webViewVersion(){
    try {
      PackageInfo p=WebView.getCurrentWebViewPackage();
      return Integer.parseInt(p.versionName.split("\\.")[0]);
    } catch(Exception e){return 0;}
  }
  // Old Android images ship a WebView that cannot run the app. Say so instead of showing a blank page.
  private void askForWebViewUpdate(){
    LinearLayout box=new LinearLayout(this);
    box.setOrientation(LinearLayout.VERTICAL);
    box.setGravity(Gravity.CENTER);
    int pad=(int)(28*getResources().getDisplayMetrics().density);
    box.setPadding(pad,pad,pad,pad);
    TextView t=new TextView(this);
    t.setText("One update needed\n\nLifeMap uses Android System WebView to show your plan securely. The version on this phone is too old.\n\nUpdate it from the Play Store, then open LifeMap again.");
    t.setTextColor(0xffffffff);
    t.setTextSize(17);
    Button b=new Button(this);
    b.setText("Update WebView");
    b.setOnClickListener(v->openOutside(Uri.parse("https://play.google.com/store/apps/details?id=com.google.android.webview")));
    box.addView(t);
    box.addView(b);
    ScrollView scroll=new ScrollView(this);
    scroll.setFillViewport(true);
    scroll.addView(box);
    frame.addView(scroll);
  }
  private WebView newWebView(){
    WebView v=new WebView(this);
    WebSettings s=v.getSettings();
    s.setAllowFileAccess(false);
    s.setAllowContentAccess(false);
    s.setGeolocationEnabled(false);
    s.setSaveFormData(false);
    s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
    s.setDomStorageEnabled(true);
    s.setJavaScriptEnabled(true);
    applyTextSize(v);
    v.setBackgroundColor(0xfff4f6fa);
    v.setWebViewClient(new LocalClient());
    return v;
  }
  private void applyTextSize(WebView v){
    fontScale=getResources().getConfiguration().fontScale;
    v.getSettings().setTextZoom(Math.round(fontScale*100));
  }
  private void startWeb(Bundle state){
    WebView.setWebContentsDebuggingEnabled(BuildConfig.QA); // developer Android images turn it on by default
    web=newWebView();
    web.addJavascriptInterface(new Bridge(),"LifeMapNative");
    web.getSettings().setSupportMultipleWindows(true);
    web.setWebChromeClient(new WebChromeClient(){
      // target=_blank: read the notice in a layer above, so a half-filled sign-up form survives.
      @Override public boolean onCreateWindow(WebView v,boolean dialog,boolean gesture,Message result){
        if(!gesture) return false;
        closeReader();
        reader=newWebView();
        readerBox=new LinearLayout(MainActivity.this);
        readerBox.setOrientation(LinearLayout.VERTICAL);
        readerBox.setBackgroundColor(0xff092758);
        Button close=new Button(MainActivity.this,null,android.R.attr.borderlessButtonStyle);
        close.setText("\u2715  Close");
        close.setAllCaps(false);
        close.setTextColor(0xffffffff);
        close.setOnClickListener(b->closeReader());
        readerBox.addView(close,new LinearLayout.LayoutParams(-2,-2));
        readerBox.addView(reader,new LinearLayout.LayoutParams(-1,0,1));
        frame.addView(readerBox);
        ((WebView.WebViewTransport)result.obj).setWebView(reader);
        result.sendToTarget();
        return true;
      }
    });
    frame.addView(web,0);
    if(state==null || web.restoreState(state)==null) web.loadUrl("https://"+HOST+"/");
  }
  private void closeReader(){
    if(reader==null) return;
    frame.removeView(readerBox);
    readerBox.removeAllViews();
    reader.destroy();
    reader=null;
    readerBox=null;
  }
  @Override protected void onSaveInstanceState(Bundle out){
    super.onSaveInstanceState(out);
    if(web!=null) web.saveState(out);
  }
  // Keep React and in-progress edits alive across display, text-size and theme changes.
  @Override public void onConfigurationChanged(Configuration config){
    super.onConfigurationChanged(config);
    if(web==null) return;
    applyTextSize(web);
    if(reader!=null) applyTextSize(reader);
    web.evaluateJavascript("window.dispatchEvent(new Event('lifemap-text'))",null);
    View root=getWindow().getDecorView();
    root.post(()->{root.requestApplyInsets();root.requestLayout();if(web!=null)web.invalidate();});
  }
  private void back(){
    if(web==null){moveTaskToBack(true);return;}
    if(reader!=null){closeReader();return;}
    web.evaluateJavascript("Boolean(window.lifemapBack&&window.lifemapBack())",result->{
      if("true".equals(result) || web==null) return;
      if(web.canGoBack()) web.goBack();else moveTaskToBack(true);
    });
  }
  @Override public void onBackPressed(){back();}
  @Override protected void onDestroy(){if(google!=null)google.cancel("Google sign-in was cancelled");closeReader();if(web!=null)web.destroy();super.onDestroy();}
}
