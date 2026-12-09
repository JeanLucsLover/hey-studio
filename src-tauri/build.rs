fn main() {
    build_opus();
    tauri_build::build()
}

/// libopus (vendor/opus, BSD-3-Clause, from Xiph.Org) compiled straight in with `cc`: plain C, float build, no
/// SIMD extras and none of the neural-network parts. The file lists come from libopus's own .mk files.
fn build_opus() {
    let dir = std::path::Path::new("vendor/opus");
    let list = |mk: &str, var: &str| -> Vec<std::path::PathBuf> {
        let text = std::fs::read_to_string(dir.join(mk)).expect(mk);
        let mut out = Vec::new();
        let mut on = false;
        for line in text.lines() {
            let t = line.trim();
            if !on {
                on = t.starts_with(var) && t[var.len()..].trim_start().starts_with('=');
                continue;
            }
            let name = t.trim_end_matches('\\').trim();
            if !name.is_empty() {
                out.push(dir.join(name));
            }
            if !t.ends_with('\\') {
                break;
            }
        }
        assert!(!out.is_empty(), "no {var} in {mk}");
        out
    };
    let mut files = list("opus_sources.mk", "OPUS_SOURCES");
    files.extend(list("opus_sources.mk", "OPUS_SOURCES_FLOAT"));
    files.extend(list("celt_sources.mk", "CELT_SOURCES"));
    files.extend(list("silk_sources.mk", "SILK_SOURCES"));
    files.extend(list("silk_sources.mk", "SILK_SOURCES_FLOAT"));
    let version = std::fs::read_to_string(dir.join("package_version")).unwrap();
    let version = version.split('"').nth(1).unwrap_or("unknown").to_string();
    let mut b = cc::Build::new();
    b.files(&files)
        .include(dir.join("include"))
        .include(dir.join("celt"))
        .include(dir.join("silk"))
        .include(dir.join("silk/float"))
        .include(dir.join("src"))
        .define("OPUS_BUILD", None)
        .define("USE_ALLOCA", None)
        .define("HAVE_LRINTF", "1")
        .define("PACKAGE_VERSION", format!("\"{version}\"").as_str())
        .warnings(false);
    b.compile("opus");
    println!("cargo:rerun-if-changed=vendor/opus");
}
