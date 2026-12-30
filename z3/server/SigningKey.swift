// This helper only returns the public key or a signature. It never exports the seed.
import CryptoKit
import Foundation
import Security

let service = "Z3 Server Release Signing"
let account = "ed25519-v1"
let item: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: service,
    kSecAttrAccount as String: account,
]

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

func check(_ status: OSStatus) {
    if status == errSecDuplicateItem { fail("The signing key already exists. It was left unchanged.") }
    if status != errSecSuccess {
        fail(SecCopyErrorMessageString(status, nil) as String? ?? "Keychain error \(status)")
    }
}

// DER SubjectPublicKeyInfo for Ed25519, as expected by the server verifier.
func publicKey(_ key: Curve25519.Signing.PrivateKey) -> String {
    let prefix = Data([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00])
    return (prefix + key.publicKey.rawRepresentation).base64EncodedString()
}

func read(_ attribute: CFString) -> Any? {
    var query = item
    query[attribute as String] = true
    var result: CFTypeRef?
    check(SecItemCopyMatching(query as CFDictionary, &result))
    return result
}

switch CommandLine.arguments.dropFirst().first {
case "create":
    // No trusted applications. Even this tool must ask for access on subsequent reads.
    var access: SecAccess?
    check(SecAccessCreate(service as CFString, [] as CFArray, &access))
    guard let access else { fail("Cannot require Keychain confirmation.") }
    let key = Curve25519.Signing.PrivateKey()
    var attributes = item
    attributes[kSecAttrLabel as String] = service
    attributes[kSecAttrComment as String] = publicKey(key)
    attributes[kSecAttrAccess as String] = access
    attributes[kSecValueData as String] = key.rawRepresentation.base64EncodedData()
    check(SecItemAdd(attributes as CFDictionary, nil))
    print(publicKey(key))
case "public":
    guard let attributes = read(kSecReturnAttributes) as? [String: Any],
          let value = attributes[kSecAttrComment as String] as? String else {
        fail("Missing public key.")
    }
    print(value)
case "sign":
    let payload = FileHandle.standardInput.readDataToEndOfFile()
    guard let stored = read(kSecReturnData) as? Data,
          let seed = Data(base64Encoded: stored),
          let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: seed),
          let signature = try? key.signature(for: payload) else {
        fail("Cannot sign with the stored key.")
    }
    print(signature.base64EncodedString())
default:
    fail("Choose create, public or sign.")
}
