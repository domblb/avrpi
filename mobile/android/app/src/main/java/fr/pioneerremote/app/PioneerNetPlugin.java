package fr.pioneerremote.app;

import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.provider.Settings;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;

import androidx.core.content.FileProvider;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Réseau local pour la WebView : sockets TCP bruts (protocole Pioneer, ports 23 / 8102), découverte SSDP en multicast
 * et liste des adresses IPv4 locales. Le protocole lui-même est en JavaScript (même code que la version navigateur).
 */
@CapacitorPlugin(
    name = "PioneerNet",
    permissions = { @Permission(strings = { "android.permission.ACCESS_LOCAL_NETWORK" }, alias = "localNetwork") }
)
public class PioneerNetPlugin extends Plugin {
    private final ConcurrentHashMap<Integer, Socket> sockets = new ConcurrentHashMap<>();
    private final AtomicInteger ids = new AtomicInteger(1);
    private final ExecutorService pool = Executors.newCachedThreadPool();
    // Les écritures restent dans l'ordre : un seul thread.
    private final ExecutorService writer = Executors.newSingleThreadExecutor();
    private final ExecutorService disk = Executors.newSingleThreadExecutor();
    // Écran détruit : plus rien ne s'ouvre. Une connexion en attente aboutissait après coup, restait ouverte sans personne
    // pour la lire (l'ampli n'en accepte souvent qu'une), et arrêtait l'appli par une erreur non rattrapée.
    private volatile boolean destroyed = false;

    /** Lance une tâche ; écran déjà fermé : l'appel est refusé au lieu d'arrêter l'appli. */
    private void run(ExecutorService on, PluginCall call, Runnable task) {
        try {
            on.execute(task);
        } catch (RejectedExecutionException e) {
            call.reject("closed");
        }
    }

    private ConnectivityManager cm;
    // Réseaux Wi-Fi présents, et celui auquel le processus est lié (null : réseau par défaut du téléphone)
    private final Set<Network> wifis = Collections.newSetFromMap(new ConcurrentHashMap<Network, Boolean>());
    private volatile Network bound = null;
    // Surveillance du Wi-Fi, gardée pour pouvoir l'arrêter (voir handleOnDestroy)
    private ConnectivityManager.NetworkCallback wifiWatch;

    private synchronized void bindTo(Network n) {
        try { if (cm.bindProcessToNetwork(n)) bound = n; } catch (Exception ignored) { /* on garde le réseau par défaut */ }
    }

    @Override
    public void load() {
        // Sans Internet sur le Wi-Fi, Android peut router le trafic vers le mobile : on force le Wi-Fi pour ce processus.
        // Le lien est refait à chaque retour du Wi-Fi : lié à un réseau disparu (Wi-Fi coupé puis rallumé, box redémarrée),
        // le processus n'ouvre plus aucune connexion tant que l'appli n'est pas fermée.
        try {
            cm = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
            for (Network n : cm.getAllNetworks()) {
                NetworkCapabilities caps = cm.getNetworkCapabilities(n);
                if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                    wifis.add(n);
                    bindTo(n);
                    break;
                }
            }
            NetworkRequest wifi = new NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)   // un Wi-Fi sans accès à Internet convient aussi
                .build();
            wifiWatch = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(Network n) {
                    wifis.add(n);
                    bindTo(n);
                    // L'appli retente sa connexion tout de suite au lieu d'attendre sa prochaine tentative (jusqu'à 30 s)
                    notifyListeners("wifiAvailable", new JSObject());
                }

                @Override
                public void onLost(Network n) {
                    wifis.remove(n);
                    if (!n.equals(bound)) return;
                    // Le réseau lié a disparu : on se lie à un autre Wi-Fi s'il y en a un, sinon on rend le réseau par défaut
                    Network other = null;
                    for (Network w : wifis) { other = w; break; }
                    bindTo(other);
                }
            };
            cm.registerNetworkCallback(wifi, wifiWatch);
        } catch (Exception ignored) { /* pas de Wi-Fi : on garde le réseau par défaut */ }
    }

    /**
     * Écran détruit alors que le processus survit (« retour » sur Android 7 à 11, écran repris par le système) : la liaison
     * avec l'ampli restait ouverte sans plus personne pour la lire, alors que beaucoup d'amplis n'en acceptent qu'une, et
     * chaque relance ajoutait une surveillance du Wi-Fi. Tout ce que ce greffon a ouvert est rendu.
     */
    @Override
    protected void handleOnDestroy() {
        destroyed = true;
        // Oubliées avant d'être fermées : la boucle de lecture ne signale alors rien à un écran disparu
        Socket[] open = sockets.values().toArray(new Socket[0]);
        sockets.clear();
        for (Socket s : open) { try { s.close(); } catch (Exception ignored) { } }
        try { if (cm != null && wifiWatch != null) cm.unregisterNetworkCallback(wifiWatch); } catch (Exception ignored) { /* jamais enregistrée */ }
        wifiWatch = null;
        pool.shutdownNow();
        writer.shutdownNow();
        disk.shutdown();   // les réglages déjà confiés sont écrits quand même
        super.handleOnDestroy();
    }

    /** Android 16 : accès au réseau local en permission d'exécution ; inutile avant. */
    @PluginMethod
    @Override
    public void requestPermissions(PluginCall call) {
        if (Build.VERSION.SDK_INT < 36) {
            call.resolve();
            return;
        }
        super.requestPermissions(call);
    }

    /** Lecture de l'ampli (« cache ») et réglages (« settings ») : écrits tout de suite (commit), contrairement au stockage de la WebView, dans l'ordre et sans retenir les commandes. */
    @PluginMethod
    public void saveCache(PluginCall call) {
        final String key = call.getString("key", "cache"), value = call.getString("value");
        run(disk, call, () -> {
            getContext().getSharedPreferences("avrpi", Context.MODE_PRIVATE).edit().putString(key, value).commit();
            call.resolve();
        });
    }

    @PluginMethod
    public void loadCache(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("value", getContext().getSharedPreferences("avrpi", Context.MODE_PRIVATE).getString(call.getString("key", "cache"), null));
        call.resolve(ret);
    }

    /** Robot de test de Google (Firebase Test Lab, lancé à chaque envoi sur Google Play) : ni compté, ni rapporté. */
    @PluginMethod
    public void isTestLab(PluginCall call) {
        JSObject r = new JSObject();
        r.put("testLab", "true".equals(Settings.System.getString(getContext().getContentResolver(), "firebase.test.lab")));
        call.resolve(r);
    }

    /** Numéro de version installé (versionCode) : le seul qui distingue deux mises à jour de la même version X.Y.Z. */
    @PluginMethod
    public void appBuild(PluginCall call) {
        try {
            PackageInfo info = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            JSObject r = new JSObject();
            r.put("build", Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode);
            call.resolve(r);
        } catch (PackageManager.NameNotFoundException e) {
            call.resolve();   // inconnu : le rapport part sans ce numéro
        }
    }

    /** Boutons de volume du téléphone : interceptés par MainActivity et renvoyés à la WebView quand c'est activé. */
    @PluginMethod
    public void setVolumeKeys(PluginCall call) {
        MainActivity.volumeKeys = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        call.resolve();
    }

    /**
     * Rapport de diagnostic : fichier JSON écrit dans le cache et partagé (FileProvider). Avec « email », seules les
     * applis de messagerie sont proposées, destinataire et objet déjà remplis ; sinon, menu de partage complet.
     */
    @PluginMethod
    public void shareReport(PluginCall call) {
        String text = call.getString("text", "");
        String fileName = call.getString("fileName", "pioneer-report.json").replaceAll("[^\\w.\\-]", "_");
        String subject = call.getString("subject", "");
        String body = call.getString("body", "");
        String email = call.getString("email", "");
        String title = call.getString("title", "Share the report");   // traduit par la WebView, dans la langue de l'appli
        try {
            File dir = new File(getContext().getCacheDir(), "reports");
            if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("cache inaccessible");
            File f = new File(dir, fileName);
            try (FileOutputStream out = new FileOutputStream(f)) { out.write(text.getBytes(StandardCharsets.UTF_8)); }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", f);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("application/json");
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.putExtra(Intent.EXTRA_SUBJECT, subject);
            send.putExtra(Intent.EXTRA_TEXT, body);
            send.setClipData(ClipData.newRawUri(fileName, uri));
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            // « Partager autrement » : le menu de partage complet (mail, messagerie, Drive…) ; une appli de mail choisie
            // y trouve l'adresse de l'auteur déjà remplie
            if (!email.isEmpty()) send.putExtra(Intent.EXTRA_EMAIL, new String[] { email });
            getActivity().startActivity(Intent.createChooser(send, title));
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage() != null ? e.getMessage() : "partage impossible");
        }
    }

    /** Ouvre un lien (dépôt, mise à jour, Patreon) dans le navigateur du téléphone. */
    @PluginMethod
    public void openUrl(PluginCall call) {
        String url = call.getString("url", "");
        if (!url.startsWith("https://")) {
            call.reject("Lien refusé");
            return;
        }
        try {
            Intent view = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            view.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(view);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("Aucun navigateur");
        }
    }

    @PluginMethod
    public void connect(PluginCall call) {
        final String host = call.getString("host");
        final int port = call.getInt("port", 0);
        final int timeout = call.getInt("timeout", 5000);
        if (host == null || port <= 0) {
            call.reject("Adresse invalide");
            return;
        }
        run(pool, call, () -> {
            Socket s = new Socket();
            try {
                InetSocketAddress target = new InetSocketAddress(host, port);
                // Nom introuvable : même mot que Node, reconnu par le diagnostic et masqué dans les rapports
                if (target.isUnresolved()) throw new java.net.UnknownHostException("ENOTFOUND " + host);
                s.connect(target, timeout);
                s.setTcpNoDelay(true);
                s.setKeepAlive(true);   // détecte une connexion à moitié fermée (ampli débranché)
            } catch (Exception e) {
                try { s.close(); } catch (Exception ignored) { }
                call.reject(e.getMessage() != null ? e.getMessage() : "connexion impossible");
                return;
            }
            final int id = ids.getAndIncrement();
            sockets.put(id, s);
            if (destroyed) {   // vérifié après l'ajout : fermée ici ou par handleOnDestroy, jamais oubliée
                sockets.remove(id);
                try { s.close(); } catch (Exception ignored) { }
                return;
            }
            JSObject r = new JSObject();
            r.put("id", id);
            call.resolve(r);
            readLoop(id, s);
        });
    }

    /** Lecture jusqu'à la fermeture, sur le thread qui a ouvert la connexion. */
    private void readLoop(int id, Socket s) {
        String error = null;
        try {
            InputStream in = s.getInputStream();
            byte[] buf = new byte[2048];
            int n;
            while ((n = in.read(buf)) >= 0) {
                JSObject o = new JSObject();
                o.put("id", id);
                o.put("data", new String(buf, 0, n, StandardCharsets.ISO_8859_1));
                notifyListeners("tcpData", o);
            }
        } catch (Exception e) {
            error = e.getMessage();
        }
        // Fermé côté ampli ou erreur réseau (pas de notification si JS a déjà fermé le socket)
        if (sockets.remove(id) != null) {
            try { s.close(); } catch (Exception ignored) { }
            JSObject o = new JSObject();
            o.put("id", id);
            if (error != null) o.put("error", error);
            notifyListeners("tcpClose", o);
        }
    }

    @PluginMethod
    public void write(PluginCall call) {
        final Socket s = sockets.get(call.getInt("id", -1));
        final String data = call.getString("data");
        if (s == null || data == null) {
            call.reject("Socket fermé");
            return;
        }
        run(writer, call, () -> {
            try {
                s.getOutputStream().write(data.getBytes(StandardCharsets.ISO_8859_1));
                s.getOutputStream().flush();
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "écriture impossible");
            }
        });
    }

    @PluginMethod
    public void close(PluginCall call) {
        Socket s = sockets.remove(call.getInt("id", -1));
        if (s != null) {
            try { s.close(); } catch (Exception ignored) { }
        }
        call.resolve();
    }

    @PluginMethod
    public void localAddresses(PluginCall call) {
        // Adresses du Wi-Fi (ou de l'Ethernet) seulement : celles des données mobiles ou d'un VPN feraient balayer un
        // réseau qui n'est pas celui de la maison.
        JSArray list = new JSArray();
        Set<String> seen = new HashSet<>();
        try {
            ConnectivityManager c = cm != null ? cm : (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
            for (Network n : c.getAllNetworks()) {
                NetworkCapabilities caps = c.getNetworkCapabilities(n);
                if (caps == null || caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) continue;
                if (!caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) && !caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) continue;
                LinkProperties lp = c.getLinkProperties(n);
                if (lp == null) continue;
                for (LinkAddress la : lp.getLinkAddresses()) {
                    InetAddress a = la.getAddress();
                    if (a instanceof java.net.Inet4Address && !a.isLoopbackAddress() && seen.add(a.getHostAddress())) list.put(a.getHostAddress());
                }
            }
        } catch (Exception ignored) { }
        // Rien ainsi (téléphone en partage de connexion : son point d'accès n'est pas un « réseau » pour Android) :
        // interfaces Wi-Fi ou Ethernet reconnues à leur nom.
        if (list.length() == 0) {
            try {
                for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                    String name = ni.getName();
                    if (!ni.isUp() || ni.isLoopback() || name == null) continue;
                    if (!(name.startsWith("wlan") || name.startsWith("swlan") || name.startsWith("softap") || name.startsWith("ap") || name.startsWith("eth"))) continue;
                    for (InetAddress a : Collections.list(ni.getInetAddresses())) {
                        if (a instanceof java.net.Inet4Address && seen.add(a.getHostAddress())) list.put(a.getHostAddress());
                    }
                }
            } catch (Exception ignored) { }
        }
        JSObject r = new JSObject();
        r.put("addresses", list);
        call.resolve(r);
    }

    /** Recherche UPnP : renvoie { host, xml } pour chaque appareil qui répond (le tri Pioneer se fait côté JS). */
    @PluginMethod
    public void ssdp(PluginCall call) {
        final int timeout = call.getInt("timeout", 3000);
        run(pool, call, () -> {
            WifiManager wifi = (WifiManager) getContext().getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            WifiManager.MulticastLock lock = null;
            // Pages de description lues en parallèle : un appareil muet ne fait plus manquer les réponses suivantes
            Map<String, Future<String>> pages = new LinkedHashMap<>();
            JSArray out = new JSArray();
            DatagramSocket sock = null;
            try {
                if (wifi != null) {
                    lock = wifi.createMulticastLock("pioneer-ssdp");
                    lock.setReferenceCounted(false);
                    lock.acquire();
                }
                sock = new DatagramSocket();
                sock.setSoTimeout(300);
                byte[] msg = ("M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: upnp:rootdevice\r\n\r\n")
                    .getBytes(StandardCharsets.US_ASCII);
                InetAddress group = InetAddress.getByName("239.255.255.250");
                sock.send(new DatagramPacket(msg, msg.length, group, 1900));
                long end = System.currentTimeMillis() + timeout;
                boolean resent = false;
                byte[] buf = new byte[2048];
                while (System.currentTimeMillis() < end) {
                    if (!resent && System.currentTimeMillis() > end - timeout + 500) {
                        sock.send(new DatagramPacket(msg, msg.length, group, 1900));
                        resent = true;
                    }
                    DatagramPacket p = new DatagramPacket(buf, buf.length);
                    try {
                        sock.receive(p);
                    } catch (java.net.SocketTimeoutException e) {
                        continue;
                    }
                    String host = p.getAddress().getHostAddress();
                    String text = new String(p.getData(), 0, p.getLength(), StandardCharsets.ISO_8859_1);
                    java.util.regex.Matcher m = java.util.regex.Pattern.compile("(?im)^location:\\s*(.+)$").matcher(text);
                    if (!m.find() || pages.containsKey(host)) continue;
                    final String location = m.group(1).trim();
                    pages.put(host, pool.submit(() -> fetch(location)));
                }
            } catch (Exception ignored) {
                /* multicast indisponible : le balayage TCP prendra le relais */
            } finally {
                if (sock != null) sock.close();
                if (lock != null && lock.isHeld()) lock.release();
            }
            // Attente commune à toutes les pages encore en route, bornée
            long limit = System.currentTimeMillis() + FETCH_MS;
            for (Map.Entry<String, Future<String>> e : pages.entrySet()) {
                String xml = "";
                try {
                    xml = e.getValue().get(Math.max(1, limit - System.currentTimeMillis()), TimeUnit.MILLISECONDS);
                } catch (Exception ignored) { /* trop lente ou illisible */ }
                if (xml.isEmpty()) continue;
                JSObject o = new JSObject();
                o.put("host", e.getKey());
                o.put("xml", xml);
                out.put(o);
            }
            JSObject r = new JSObject();
            r.put("responses", out);
            call.resolve(r);
        });
    }

    /** Trame eISCP : en-tête « ISCP » de 16 octets (taille d'en-tête, taille des données, version 1) puis le message. */
    private static byte[] iscpFrame(String body) {
        byte[] b = body.getBytes(StandardCharsets.ISO_8859_1);
        byte[] f = new byte[16 + b.length];
        f[0] = 'I'; f[1] = 'S'; f[2] = 'C'; f[3] = 'P';
        f[7] = 16;
        f[8] = (byte) (b.length >>> 24); f[9] = (byte) (b.length >>> 16); f[10] = (byte) (b.length >>> 8); f[11] = (byte) b.length;
        f[12] = 1;
        System.arraycopy(b, 0, f, 16, b.length);
        return f;
    }

    /**
     * Découverte eISCP (Onkyo, Integra, Pioneer récents) : diffusion UDP de « ECNQSTN » sur le port 60128, comme le
     * serveur (lib/discovery.js). Renvoie { responses: [{ host, data }] }, une réponse par appareil (texte brut en
     * latin1), lue côté JS par parseEcn (lib/discovery-core.js) : modèle, port annoncé (60128 ou autre), région.
     * L'identifiant (souvent la MAC) n'y est gardé qu'en mémoire, hors JSON, pour reconnaître l'ampli à une nouvelle
     * adresse ; rien n'est journalisé ni écrit ici.
     */
    @PluginMethod
    public void ecn(PluginCall call) {
        final int timeout = Math.max(500, Math.min(call.getInt("timeout", 3000), 10000));
        run(pool, call, () -> {
            WifiManager wifi = (WifiManager) getContext().getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            WifiManager.MulticastLock lock = null;
            Set<String> seen = new HashSet<>();
            JSArray out = new JSArray();
            DatagramSocket sock = null;
            try {
                if (wifi != null) {
                    lock = wifi.createMulticastLock("pioneer-ecn");
                    lock.setReferenceCounted(false);
                    lock.acquire();
                }
                sock = new DatagramSocket();
                sock.setBroadcast(true);
                sock.setSoTimeout(300);
                byte[][] queries = { iscpFrame("!xECNQSTN\r"), iscpFrame("!pECNQSTN\r") };
                // Diffusion générale et diffusion de chaque réseau local (certains routeurs ne relaient que la seconde)
                Set<InetAddress> targets = new HashSet<>();
                targets.add(InetAddress.getByName("255.255.255.255"));
                try {
                    for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                        if (!ni.isUp() || ni.isLoopback()) continue;
                        for (java.net.InterfaceAddress ia : ni.getInterfaceAddresses()) {
                            if (ia.getBroadcast() != null) targets.add(ia.getBroadcast());
                        }
                    }
                } catch (Exception ignored) { /* diffusion générale seulement */ }
                long start = System.currentTimeMillis(), end = start + timeout;
                boolean resent = false;
                for (InetAddress t : targets) for (byte[] q : queries) {
                    try { sock.send(new DatagramPacket(q, q.length, t, 60128)); } catch (Exception ignored) { }
                }
                byte[] buf = new byte[2048];
                while (System.currentTimeMillis() < end) {
                    if (!resent && System.currentTimeMillis() > start + 500) {
                        for (InetAddress t : targets) for (byte[] q : queries) {
                            try { sock.send(new DatagramPacket(q, q.length, t, 60128)); } catch (Exception ignored) { }
                        }
                        resent = true;
                    }
                    DatagramPacket p = new DatagramPacket(buf, buf.length);
                    try {
                        sock.receive(p);
                    } catch (java.net.SocketTimeoutException e) {
                        continue;
                    }
                    String text = new String(p.getData(), 0, p.getLength(), StandardCharsets.ISO_8859_1);
                    // Sa propre question qui revient (diffusion) : ignorée ; une réponse par appareil
                    if (!text.contains("ECN") || text.contains("ECNQSTN")) continue;
                    String host = p.getAddress().getHostAddress();
                    if (!seen.add(host)) continue;
                    JSObject o = new JSObject();
                    o.put("host", host);
                    o.put("data", text);
                    out.put(o);
                }
            } catch (Exception ignored) {
                /* diffusion indisponible : SSDP et balayage TCP prennent le relais */
            } finally {
                if (sock != null) sock.close();
                if (lock != null && lock.isHeld()) lock.release();
            }
            JSObject r = new JSObject();
            r.put("responses", out);
            call.resolve(r);
        });
    }

    /** « Wake-on-LAN » : six octets FF puis seize fois la MAC, en diffusion sur les ports 9 et 7, trois fois. */
    @PluginMethod
    public void wol(PluginCall call) {
        final String mac = call.getString("mac", "").replaceAll("[^0-9A-Fa-f]", "");
        if (mac.length() != 12) {
            call.reject("Adresse invalide");
            return;
        }
        run(pool, call, () -> {
            byte[] packet = new byte[102];
            for (int i = 0; i < 6; i++) packet[i] = (byte) 0xff;
            for (int i = 6; i < packet.length; i++) packet[i] = (byte) Integer.parseInt(mac.substring((i % 6) * 2, (i % 6) * 2 + 2), 16);
            boolean sent = false;
            try (DatagramSocket sock = new DatagramSocket()) {
                sock.setBroadcast(true);
                Set<InetAddress> targets = new HashSet<>();
                targets.add(InetAddress.getByName("255.255.255.255"));
                try {
                    for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                        if (!ni.isUp() || ni.isLoopback()) continue;
                        for (java.net.InterfaceAddress ia : ni.getInterfaceAddresses()) {
                            if (ia.getBroadcast() != null) targets.add(ia.getBroadcast());
                        }
                    }
                } catch (Exception ignored) { /* diffusion générale seulement */ }
                for (int round = 0; round < 3; round++) {
                    for (InetAddress t : targets) for (int port : new int[] { 9, 7 }) {
                        try { sock.send(new DatagramPacket(packet, packet.length, t, port)); sent = true; } catch (Exception ignored) { }
                    }
                    Thread.sleep(300);
                }
            } catch (Exception ignored) { /* diffusion indisponible : dit par le refus ci-dessous */ }
            if (sent) call.resolve(); else call.reject("wol");
        });
    }

    /** Durée totale d'une page de description : le délai de lecture seul laissait un appareil qui répond octet par octet bloquer la recherche. */
    private static final long FETCH_MS = 4000;

    private String fetch(String url) {
        long limit = System.currentTimeMillis() + FETCH_MS;
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(2000);
            c.setReadTimeout(2000);
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            try (InputStream in = c.getInputStream()) {
                byte[] buf = new byte[2048];
                int n;
                while ((n = in.read(buf)) >= 0 && b.size() < 100000) {
                    if (System.currentTimeMillis() > limit) return "";
                    b.write(buf, 0, n);
                }
            }
            return b.toString("UTF-8");
        } catch (Exception e) {
            return "";
        } finally {
            if (c != null) c.disconnect();
        }
    }
}
