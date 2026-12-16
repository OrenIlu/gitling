fn main() {
    // tauri_build embeds icons/icon.ico into the exe, but doesn't re-run when
    // only an icon changes, which leaves a stale icon in the binary.
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build()
}
