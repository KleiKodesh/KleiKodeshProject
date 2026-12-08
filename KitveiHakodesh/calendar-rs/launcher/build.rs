fn main() {
    // The exe's icon, version details and manifest (DPI awareness, Windows' modern controls).
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        println!("cargo:rerun-if-env-changed=KK_VERSION");
        println!("cargo:rerun-if-changed=assets/app.manifest");
        let version = std::env::var("KK_VERSION").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| "0.0.0".into());
        let mut res = winresource::WindowsResource::new();
        res.set_icon("../app/assets/calendar.ico")
            .set_manifest_file("../app/assets/app.manifest")
            .set("ProductName", "כלי קודש")
            .set("FileDescription", "לוח שנה עברי")
            .set("CompanyName", "צוות כלי קודש")
            .set("ProductVersion", &version)
            .set("FileVersion", &version);
        if let Err(e) = res.compile() {
            println!("cargo:warning=icon / version resource not embedded: {e}");
        }
    }
}
