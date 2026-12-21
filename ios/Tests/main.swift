import Foundation

for invalid in [
    "https://user:password@192.168.0.1",
    "http://192.168.0.1/photo?id=1", "http://192.168.0.1#fragment",
    "ftp://10.0.0.1", "https://example.org", "http://127.0.0.1",
    "172.32.0.1", "172.15.0.1", "192.168.1.1:65536", "192.168.001.01", ""
] {
    precondition(localServer(invalid) == nil, "Unexpected address: " + invalid)
}
for (input, output) in [
    ("192.168.1.2:4173", "http://192.168.1.2:4173"),
    (" HTTPS://NAS.local:443 ", "https://nas.local"),
    ("10.1.2.3:80", "http://10.1.2.3"),
    ("172.16.0.1", "http://172.16.0.1"),
    ("172.31.255.254:8080", "http://172.31.255.254:8080")
] {
    precondition(localServer(input)?.absoluteString == output, "Invalid normalization: " + input)
}
let source = #"{"spaces":[{"id":"s","name":"手机","base":null,"writable":true}],"albums":[{"id":"a","name":"旅行","base":"s","writable":false}]}"#
let library = try JSONDecoder().decode(Library.self, from: Data(source.utf8))
precondition(library.spaces[0].writable && !library.albums[0].writable)
precondition(library.albums[0].base == library.spaces[0].id)
print("Validated local origins and upload destinations")
