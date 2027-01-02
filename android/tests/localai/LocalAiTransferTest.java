package MYPRO_PACKAGE.localai;
import java.io.*;
import java.net.*;
import java.nio.file.*;
import java.security.*;
import java.util.*;
import com.sun.net.httpserver.HttpServer;

/** Actual production disk-copy/verify/publish logic + local Range HTTP server.
 * No Android runtime or model weights needed. */
public class LocalAiTransferTest {
  interface Checked {void run()throws Exception;}
  static void check(boolean v,String desc){if(!v)throw new AssertionError(desc);System.out.println("PASS "+desc);}
  static void fails(Checked f)throws Exception{try{f.run();throw new AssertionError("Unexpected success");}catch(IOException ok){}}
  static String sha(byte[] data)throws Exception{return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(data));}
  public static void main(String[] args)throws Exception{
    byte[] data=new byte[1024*1024+77];new Random(2027).nextBytes(data);
    File dir=Files.createTempDirectory("local-ai-transfer").toFile(),part=new File(dir,"candidate.part"),dest=new File(dir,"candidate.litertlm");
    HttpServer server=HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
    server.createContext("/model",ex->{
      String range=ex.getRequestHeaders().getFirst("Range");
      int start=range==null?0:Integer.parseInt(range.substring(6,range.length()-1));
      if(start>0)ex.getResponseHeaders().set("Content-Range","bytes "+start+"-"+(data.length-1)+"/"+data.length);
      ex.sendResponseHeaders(start>0?206:200,data.length-start);
      try(OutputStream out=ex.getResponseBody()){out.write(data,start,data.length-start);}catch(IOException ignored){}
    });server.start();
    try{
      String url="http://127.0.0.1:"+server.getAddress().getPort()+"/model";
      HttpURLConnection c=(HttpURLConnection)new URL(url).openConnection();
      try(InputStream in=c.getInputStream()){
        fails(()->LocalAiTransfer.copy(in,part,0,data.length,()->{},count->{if(count>=262144)throw new IOException("simulated disconnect");}));
      }finally{c.disconnect();}
      long partial=part.length();check(partial>0&&partial<data.length&&!dest.exists(),"interrupted download preserves bytes and no ready file");
      fails(()->LocalAiTransfer.responseOffset(206,"bytes 0-10/11",partial,data.length));
      check(part.length()==partial,"invalid Content-Range does not modify saved part");
      HttpURLConnection resumed=(HttpURLConnection)new URL(url).openConnection();resumed.setRequestProperty("Range","bytes="+partial+"-");
      long accepted=LocalAiTransfer.responseOffset(resumed.getResponseCode(),resumed.getHeaderField("Content-Range"),partial,data.length);
      check(accepted==partial,"Range HTTP server resumes at exact saved offset");
      try(InputStream in=resumed.getInputStream()){LocalAiTransfer.copy(in,part,accepted,data.length,()->{},n->{});}finally{resumed.disconnect();}
      check(Arrays.equals(data,Files.readAllBytes(part.toPath())),"resumed bytes match the original exactly");
      fails(()->LocalAiTransfer.verify(part,data.length,"0".repeat(64),()->{}));
      check(part.exists()&&!dest.exists(),"checksum mismatch retains part and never publishes");
      LocalAiTransfer.verify(part,data.length,sha(data),()->{});
      LocalAiTransfer.publish(part,dest);
      check(dest.exists()&&!part.exists()&&Arrays.equals(data,Files.readAllBytes(dest.toPath())),"verified part atomically becomes the final file");
      Files.write(part.toPath(),Arrays.copyOf(data,123));
      long reset=LocalAiTransfer.responseOffset(200,null,123,data.length);
      LocalAiTransfer.copy(new ByteArrayInputStream(data),part,reset,data.length,()->{},n->{});
      check(reset==0&&Arrays.equals(data,Files.readAllBytes(part.toPath())),"HTTP 200 on resume truncates rather than appending");
      fails(()->LocalAiTransfer.publish(part,dest));
      check(dest.exists()&&part.exists(),"existing installed artifact never overwritten by publish");
      check(dest.delete()&&part.delete()&&!dest.exists()&&!part.exists(),"explicit removal frees both final and partial files");
    }finally{server.stop(0);for(File f:Objects.requireNonNull(dir.listFiles()))f.delete();dir.delete();}
  }
}
