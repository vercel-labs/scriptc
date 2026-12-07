use serde_json::{Value, json};
use std::{env, io, slice, thread};

type Step = unsafe extern "C" fn(*const u8, usize, *mut *const u8, *mut usize);

unsafe extern "C" {
    fn host_await_init();
    fn host_await_start(input: *const u8, len: usize, out: *mut *const u8, out_len: *mut usize);
    fn host_await_resume(input: *const u8, len: usize, out: *mut *const u8, out_len: *mut usize);
}

fn call(step: Step, input: &str) -> Result<String, Box<dyn std::error::Error>> {
    let mut out = std::ptr::null();
    let mut len = 0;
    unsafe { step(input.as_ptr(), input.len(), &mut out, &mut len) };
    if len == 0 {
        return Ok(String::new());
    }
    if out.is_null() {
        return Err(io::Error::other("invalid ScriptC result buffer").into());
    }
    // The library owns the returned bytes until the next entry. Copy them on this thread.
    Ok(std::str::from_utf8(unsafe { slice::from_raw_parts(out, len) })?.to_owned())
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    unsafe { host_await_init() };
    let scenario = env::args().nth(1).unwrap_or_default();
    let mut pending = Vec::new();
    for input in [" alpha ", "beta "] {
        let start = call(host_await_start, input)?;
        let start: Value = serde_json::from_str(&start)?;
        let request = start["request"]
            .as_str()
            .ok_or_else(|| io::Error::other("missing host request"))?
            .to_owned();
        let work = match scenario.as_str() {
            "cancel" => None,
            "reject" => Some(thread::spawn(|| Err("host rejected"))),
            _ => Some(thread::spawn(move || Ok(format!("reply({request})")))),
        };
        pending.push((start["frame"].clone(), work));
    }
    // Both frames coexist and complete in an order chosen by the host.
    for (frame, work) in pending.into_iter().rev() {
        let Some(work) = work else {
            println!("host cancelled");
            continue;
        };
        let value = match work
            .join()
            .map_err(|_| io::Error::other("host call failed"))?
        {
            Ok(value) => value,
            Err(message) => {
                println!("{message}");
                continue;
            }
        };
        println!(
            "{}",
            call(
                host_await_resume,
                &json!({ "frame": frame, "value": value }).to_string()
            )?
        );
    }
    Ok(())
}
