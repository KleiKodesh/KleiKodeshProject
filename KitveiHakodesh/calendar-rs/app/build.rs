fn main() {
    // The exe's icon and version details (what Explorer and Properties show), Windows builds only.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        println!("cargo:rerun-if-env-changed=KK_VERSION");
        let version = std::env::var("KK_VERSION").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| "0.0.0".into());
        let mut res = winresource::WindowsResource::new();
        res.set_icon("assets/calendar.ico")
            .set("ProductName", "כלי קודש")
            .set("FileDescription", "לוח שנה עברי")
            .set("CompanyName", "צוות כלי קודש")
            .set("ProductVersion", &version)
            .set("FileVersion", &version);
        if let Err(e) = res.compile() {
            println!("cargo:warning=icon / version resource not embedded: {e}");
        }
    }
    let config = slint_build::CompilerConfiguration::new().with_style("fluent".into());
    slint_build::compile_with_config("ui/app.slint", config).unwrap();
}
