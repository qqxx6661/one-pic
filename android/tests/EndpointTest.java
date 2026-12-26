package io.github.qqxx6661.onepic;

public class EndpointTest {
    public static void main(String[] args) {
        assert Endpoint.parse("192.168.1.23").equals("http://192.168.1.23:4183");
        assert Endpoint.parse(" 10.0.0.2:4173/ ").equals("http://10.0.0.2:4173");
        assert Endpoint.parse("http://172.31.12.3:80/#folders").equals("http://172.31.12.3");
        assert Endpoint.parse("https://Photos.Example.org:443/").equals("https://photos.example.org");
        assert Endpoint.parse("nas.example.org:8443").equals("https://nas.example.org:8443");
        for (String bad : new String[]{"", "file:///foo", "data:text/html,a", "ftp://localhost",
                "javascript:alert(1)", "https://host:0", "http://public.example.org", "http://172.32.0.1",
                "http://172.15.0.1", "http://192.168.0.09", "http://192.168.1.1.evil.org", "http://8.8.8.8",
                "https://user:pw@host", "https://host?token=secret", "https://host/sub", "https://host:65536",
                "https://host\\@x", "https://host%2Ffoo", "http://0x7f000001", Endpoint.DEMO}) {
            try {
                Endpoint.parse(bad);
                throw new AssertionError("accepted " + bad);
            } catch (IllegalArgumentException expected) { }
        }
        String host = "https://photos.example.org";
        String path = "/api/file/" + "ab".repeat(32);
        assert Endpoint.original(host, host + path);
        assert !Endpoint.original(host, host + path + "?q=1");
        assert !Endpoint.original(host, host + "/api/auth");
        assert !Endpoint.original(Endpoint.DEMO, Endpoint.DEMO + path);
        assert !Endpoint.allows(host, host + ".evil.org/");
        assert !Endpoint.allows(host, host + "@evil.org/");
        assert !Endpoint.allows(host, host + ":9001/");
        assert !Endpoint.allows(host, "file:///sdcard/a");
        assert Endpoint.allows(host, host + "/assets/main.js");
        System.out.println("Address, isolation and original download tests passed");
    }
}
