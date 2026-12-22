use std::{env, path::PathBuf};

fn main() {
    println!("cargo::rerun-if-env-changed=SCRIPTC_EXAMPLE_ARCHIVE");
    let file = PathBuf::from(env::var_os("SCRIPTC_EXAMPLE_ARCHIVE").expect("set the archive path"));
    assert_eq!(file.file_name().unwrap(), "libhost_await.a");
    println!("cargo::rerun-if-changed={}", file.display());
    println!(
        "cargo::rustc-link-search=native={}",
        file.parent().unwrap().display()
    );
    println!("cargo::rustc-link-lib=static=host_await");
}
