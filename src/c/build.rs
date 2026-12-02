// Gives the shared library a fixed name to be found by, so programs linked
// against it look for "libgeotini.so" (Linux and the BSDs) or
// "@rpath/libgeotini.dylib" (macOS), not for the path it was built at.
fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    let os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    match os.as_str() {
        "macos" | "ios" => println!("cargo:rustc-cdylib-link-arg=-Wl,-install_name,@rpath/libgeotini.dylib"),
        "linux" | "android" | "freebsd" | "netbsd" | "openbsd" | "dragonfly" => {
            println!("cargo:rustc-cdylib-link-arg=-Wl,-soname,libgeotini.so")
        }
        _ => {}
    }
}
