export const RUST_TOOLS_RS = `use gdk_pixbuf::Pixbuf;
use serde_json::json;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use crate::library::{cache_dir, now_secs, quotes_dir, validate_ai_endpoint, AiProviderConfig, Highlight};

// =========================================================================
// OFFLINE STARDICT DICTIONARY + ONLINE TRANSLATION + MULTI-API AI DICT (#13)
// =========================================================================
pub fn lookup_stardict_offline(word: &str, stardict_dir: &str) -> Option<(String, String)> {
    let clean = word.trim().trim_matches(|c: char| !c.is_alphanumeric() && c != '-').to_ascii_lowercase();
    if clean.is_empty() {
        return None;
    }
    let dirs = [
        PathBuf::from(stardict_dir),
        PathBuf::from("/usr/share/stardict/dic"),
        PathBuf::from(format!("{}/.stardict/dic", std::env::var("HOME").unwrap_or_default())),
    ];

    for dir in dirs {
        if !dir.exists() { continue; }
        if let Ok(entries) = fs::read_dir(&dir) {
            for ent in entries.flatten() {
                let p = ent.path();
                if p.is_dir() {
                    if let Some(hit) = search_stardict_folder(&p, &clean) {
                        return Some(hit);
                    }
                } else if p.extension().and_then(|e| e.to_str()) == Some("ifo") {
                    if let Some(hit) = search_stardict_folder(&dir, &clean) {
                        return Some(hit);
                    }
                }
            }
        }
    }
    None
}

fn search_stardict_folder(dir: &Path, word_lower: &str) -> Option<(String, String)> {
    let entries = fs::read_dir(dir).ok()?;
    let mut idx_path: Option<PathBuf> = None;
    let mut dict_path: Option<PathBuf> = None;
    let mut dict_name = "StarDict".to_string();

    for ent in entries.flatten() {
        let p = ent.path();
        let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("");
        let name_s = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        if ext == "ifo" {
            if let Ok(raw) = fs::read_to_string(&p) {
                for l in raw.lines() {
                    if let Some(v) = l.strip_prefix("bookname=") { dict_name = v.trim().to_string(); }
                }
            }
        } else if ext == "idx" {
            idx_path = Some(p);
        } else if name_s.ends_with(".dict") || name_s.ends_with(".dict.dz") {
            dict_path = Some(p);
        }
    }

    let idx_p = idx_path?;
    let dict_p = dict_path?;
    let idx_bytes = fs::read(&idx_p).ok()?;

    // Parse StarDict .idx entries: <utf8\\0><u32 offset><u32 size>
    let mut i = 0usize;
    while i < idx_bytes.len() {
        let Some(nul_rel) = idx_bytes[i..].iter().position(|&b| b == 0) else { break };
        let w = String::from_utf8_lossy(&idx_bytes[i..i + nul_rel]).to_string();
        let meta = i + nul_rel + 1;
        if meta + 8 > idx_bytes.len() { break; }
        let off = u32::from_be_bytes([idx_bytes[meta], idx_bytes[meta + 1], idx_bytes[meta + 2], idx_bytes[meta + 3]]) as usize;
        let len = u32::from_be_bytes([idx_bytes[meta + 4], idx_bytes[meta + 5], idx_bytes[meta + 6], idx_bytes[meta + 7]]) as usize;
        i = meta + 8;

        if w.to_ascii_lowercase() == word_lower {
            let dict_bytes = if dict_p.to_string_lossy().ends_with(".dz") {
                let dz_file = File::open(&dict_p).ok()?;
                let out = Command::new("gzip")
                    .arg("-dc")
                    .stdin(Stdio::from(dz_file))
                    .output()
                    .ok()?;
                if !out.status.success() { return None; }
                out.stdout
            } else {
                fs::read(&dict_p).ok()?
            };
            if off + len <= dict_bytes.len() {
                let def = String::from_utf8_lossy(&dict_bytes[off..off + len]).to_string();
                return Some((dict_name, def));
            }
        }
    }
    None
}

pub fn translate_inline_online(text: &str, target_lang: &str) -> Result<String, String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("Select text to translate.".to_string());
    }
    let lang = if target_lang.trim().is_empty() { "en" } else { target_lang.trim() };
    let encoded = percent_encode_param(trimmed);
    let url = format!(
        "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl={}&dt=t&q={}",
        lang, encoded
    );
    let out = Command::new("curl")
        .args(["-fsSL", "--max-time", "12", "-A", "Mozilla/5.0", &url])
        .output()
        .map_err(|e| format!("Translation network error: {}", e))?;
    if !out.status.success() {
        return Err("Translation request failed (check internet connection).".to_string());
    }
    let val: serde_json::Value = serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())?;
    let mut translated = String::new();
    if let Some(arr) = val.get(0).and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(seg) = item.get(0).and_then(|v| v.as_str()) {
                translated.push_str(seg);
            }
        }
    }
    if translated.trim().is_empty() {
        Err("No translation returned.".to_string())
    } else {
        Ok(translated)
    }
}

fn percent_encode_param(s: &str) -> String {
    let mut out = String::new();
    for b in s.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(*b, b'-' | b'_' | b'.' | b'~') {
            out.push(*b as char);
        } else if *b == b' ' {
            out.push_str("%20");
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

pub fn query_ai_provider(provider: &AiProviderConfig, passage: &str, mode: &str) -> Result<String, String> {
    let clean = passage.trim();
    if clean.is_empty() {
        return Err("Select a word or passage first.".to_string());
    }
    let validated_url = validate_ai_endpoint(provider)?;
    let _ = &validated_url;
    let user_prompt = if mode == "explain" {
        format!("Explain this book excerpt clearly, including difficult terms and context:\\n\\n{}", clean)
    } else {
        format!("Define and explain this word/phrase clearly in a reader dictionary style:\\n\\n{}", clean)
    };

    let tmp_req = cache_dir().join("ai_req.json");
    let _ = fs::create_dir_all(cache_dir());

    match provider.kind.as_str() {
        "gemini" => {
            if provider.api_key.trim().is_empty() {
                return Err("Add your Gemini API key in AI API Settings first.".to_string());
            }
            let base = if provider.api_url.trim().is_empty() {
                "https://generativelanguage.googleapis.com/v1beta/models"
            } else {
                provider.api_url.trim().trim_end_matches('/')
            };
            let url = format!("{}/{}:generateContent?key={}", base, provider.model.trim(), provider.api_key.trim());
            let body = json!({
                "system_instruction": { "parts": [{ "text": provider.system_prompt }] },
                "contents": [{ "parts": [{ "text": user_prompt }] }]
            });
            fs::write(&tmp_req, body.to_string()).map_err(|e| e.to_string())?;
            let out = Command::new("curl")
                .args(["-fsSL", "--max-time", "30", "-H", "Content-Type: application/json", "-d", &format!("@{}", tmp_req.display()), &url])
                .output()
                .map_err(|e| e.to_string())?;
            let _ = fs::remove_file(&tmp_req);
            if !out.status.success() {
                return Err(format!("Gemini API error: {}", String::from_utf8_lossy(&out.stderr).trim()));
            }
            let v: serde_json::Value = serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())?;
            let text = v["candidates"][0]["content"]["parts"][0]["text"].as_str().unwrap_or("").trim().to_string();
            if text.is_empty() { Err("Empty Gemini response.".to_string()) } else { Ok(text) }
        }
        "anthropic" => {
            if provider.api_key.trim().is_empty() {
                return Err("Add your Anthropic API key in AI API Settings first.".to_string());
            }
            let url = if provider.api_url.trim().is_empty() {
                "https://api.anthropic.com/v1/messages"
            } else {
                provider.api_url.trim()
            };
            let body = json!({
                "model": provider.model.trim(),
                "max_tokens": 600,
                "system": provider.system_prompt,
                "messages": [{ "role": "user", "content": user_prompt }]
            });
            fs::write(&tmp_req, body.to_string()).map_err(|e| e.to_string())?;
            let out = Command::new("curl")
                .args([
                    "-fsSL", "--max-time", "30",
                    "-H", "Content-Type: application/json",
                    "-H", &format!("x-api-key: {}", provider.api_key.trim()),
                    "-H", "anthropic-version: 2023-06-01",
                    "-d", &format!("@{}", tmp_req.display()),
                    url,
                ])
                .output()
                .map_err(|e| e.to_string())?;
            let _ = fs::remove_file(&tmp_req);
            if !out.status.success() {
                return Err(format!("Anthropic API error: {}", String::from_utf8_lossy(&out.stderr).trim()));
            }
            let v: serde_json::Value = serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())?;
            let text = v["content"][0]["text"].as_str().unwrap_or("").trim().to_string();
            if text.is_empty() { Err("Empty Anthropic response.".to_string()) } else { Ok(text) }
        }
        "ollama" => {
            let url = if provider.api_url.trim().is_empty() {
                "http://127.0.0.1:11434/api/chat"
            } else {
                provider.api_url.trim()
            };
            let body = json!({
                "model": provider.model.trim(),
                "stream": false,
                "messages": [
                    { "role": "system", "content": provider.system_prompt },
                    { "role": "user", "content": user_prompt }
                ]
            });
            fs::write(&tmp_req, body.to_string()).map_err(|e| e.to_string())?;
            let out = Command::new("curl")
                .args(["-fsSL", "--max-time", "45", "-H", "Content-Type: application/json", "-d", &format!("@{}", tmp_req.display()), url])
                .output()
                .map_err(|e| e.to_string())?;
            let _ = fs::remove_file(&tmp_req);
            if !out.status.success() {
                return Err("Ollama failed (make sure Ollama is running locally on port 11434).".to_string());
            }
            let v: serde_json::Value = serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())?;
            let text = v["message"]["content"].as_str().unwrap_or("").trim().to_string();
            if text.is_empty() { Err("Empty Ollama response.".to_string()) } else { Ok(text) }
        }
        _ => {
            // "openai" or "custom" OpenAI-compatible Chat Completions endpoint
            let url = if provider.api_url.trim().is_empty() {
                "https://api.openai.com/v1/chat/completions"
            } else {
                provider.api_url.trim()
            };
            let body = json!({
                "model": provider.model.trim(),
                "messages": [
                    { "role": "system", "content": provider.system_prompt },
                    { "role": "user", "content": user_prompt }
                ]
            });
            fs::write(&tmp_req, body.to_string()).map_err(|e| e.to_string())?;
            let mut cmd = Command::new("curl");
            cmd.args(["-fsSL", "--max-time", "30", "-H", "Content-Type: application/json"]);
            if !provider.api_key.trim().is_empty() {
                cmd.args(["-H", &format!("Authorization: Bearer {}", provider.api_key.trim())]);
            }
            let out = cmd.args(["-d", &format!("@{}", tmp_req.display()), url]).output().map_err(|e| e.to_string())?;
            let _ = fs::remove_file(&tmp_req);
            if !out.status.success() {
                return Err(format!("AI API error: {}", String::from_utf8_lossy(&out.stderr).trim()));
            }
            let v: serde_json::Value = serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())?;
            let text = v["choices"][0]["message"]["content"].as_str().unwrap_or("").trim().to_string();
            if text.is_empty() { Err("Empty AI response.".to_string()) } else { Ok(text) }
        }
    }
}

// =========================================================================
// VISUAL QUOTE-CARD PNG GENERATOR (#14)
// =========================================================================
fn esc_xml(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn wrap_lines(text: &str, max_chars: usize, max_lines: usize) -> Vec<String> {
    let mut lines = Vec::new();
    let mut cur = String::new();
    for w in text.split_whitespace() {
        if cur.len() + w.len() + 1 > max_chars && !cur.is_empty() {
            lines.push(cur.clone());
            cur.clear();
            if lines.len() >= max_lines { break; }
        }
        if !cur.is_empty() { cur.push(' '); }
        cur.push_str(w);
    }
    if !cur.is_empty() && lines.len() < max_lines { lines.push(cur); }
    lines
}

pub fn generate_quote_card_png(book_title: &str, author: &str, hl: &Highlight, out_png: &Path) -> Result<PathBuf, String> {
    let _ = fs::create_dir_all(quotes_dir());
    let quote_lines = wrap_lines(&hl.text, 34, 14);
    let note_lines = if hl.note.trim().is_empty() { Vec::new() } else { wrap_lines(&format!("Note: {}", hl.note), 42, 4) };

    let mut svg = String::from(
        "<svg xmlns='http://www.w3.org/2000/svg' width='1080' height='1350' viewBox='0 0 1080 1350'>
         <defs><linearGradient id='bg' x1='0' y1='0' x2='1' y2='1'>
           <stop offset='0%' stop-color='#fdf6e3'/><stop offset='100%' stop-color='#e8d5b5'/>
         </linearGradient></defs>
         <rect width='1080' height='1350' fill='url(#bg)'/>
         <rect x='64' y='64' width='952' height='1222' rx='28' fill='#fffdf9' stroke='#d4b996' stroke-width='4'/>
         <text x='110' y='165' font-family='Georgia, serif' font-size='96' fill='#c28b4e'>“</text>"
    );

    let mut y = 240;
    for line in &quote_lines {
        svg.push_str(&format!(
            "<text x='116' y='{}' font-family='Georgia, serif' font-size='38' fill='#292524'>{}</text>",
            y, esc_xml(line)
        ));
        y += 56;
    }

    if !note_lines.is_empty() {
        y += 28;
        svg.push_str(&format!("<line x1='116' y1='{}' x2='964' y2='{}' stroke='#e7d8c0' stroke-width='2'/>", y, y));
        y += 46;
        for nl in &note_lines {
            svg.push_str(&format!(
                "<text x='116' y='{}' font-family='sans-serif' font-size='26' fill='#57534e'>{}</text>",
                y, esc_xml(nl)
            ));
            y += 38;
        }
    }

    svg.push_str(&format!(
        "<line x1='116' y1='1120' x2='964' y2='1120' stroke='#d6c5ab' stroke-width='2'/>
         <text x='116' y='1180' font-family='Georgia, serif' font-size='32' font-weight='700' fill='#1c1917'>{}</text>
         <text x='116' y='1226' font-family='sans-serif' font-size='24' fill='#78716c'>— {}</text>
         </svg>",
        esc_xml(&book_title.chars().take(46).collect::<String>()),
        esc_xml(&author.chars().take(42).collect::<String>())
    ));

    let svg_tmp = cache_dir().join(format!("quote_{}.svg", now_secs()));
    fs::write(&svg_tmp, svg).map_err(|e| e.to_string())?;
    let pb = Pixbuf::from_file(&svg_tmp).map_err(|e| e.to_string())?;
    pb.savev(out_png, "png", &[]).map_err(|e| e.to_string())?;
    let _ = fs::remove_file(&svg_tmp);
    Ok(out_png.to_path_buf())
}

// =========================================================================
// WI-FI HTTP LAN BOOK TRANSFER SERVER WITH PIN PROTECTION (#7)
// =========================================================================
pub struct WifiServerHandle {
    pub stop_flag: Arc<AtomicBool>,
    pub received_files: Arc<Mutex<Vec<PathBuf>>>,
    pub url_display: String,
    pub pin: String,
}

pub fn local_lan_ip() -> String {
    if let Ok(out) = Command::new("hostname").arg("-I").output() {
        let first = String::from_utf8_lossy(&out.stdout).split_whitespace().next().unwrap_or("127.0.0.1").to_string();
        if !first.is_empty() { return first; }
    }
    "127.0.0.1".to_string()
}

pub fn start_wifi_transfer_server(dest_dir: PathBuf, port: u16) -> Result<WifiServerHandle, String> {
    fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
    let mut chosen_port = port;
    let mut bound_listener = None;
    for candidate in port..=port.saturating_add(10) {
        if let Ok(l) = TcpListener::bind(("0.0.0.0", candidate)) {
            chosen_port = candidate;
            bound_listener = Some(l);
            break;
        }
    }
    let listener = bound_listener.ok_or_else(|| format!("Ports {}-{} are busy.", port, port.saturating_add(10)))?;
    let _ = listener.set_nonblocking(true);

    let pin = format!("{:04}", (now_secs() % 9000) + 1000);
    let stop_flag = Arc::new(AtomicBool::new(false));
    let received_files = Arc::new(Mutex::new(Vec::new()));

    let stop_c = Arc::clone(&stop_flag);
    let rx_c = Arc::clone(&received_files);
    let pin_c = pin.clone();

    std::thread::spawn(move || {
        while !stop_c.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((stream, _addr)) => {
                    let _ = stream.set_nonblocking(false);
                    handle_http_client(stream, &dest_dir, &pin_c, &rx_c);
                }
                Err(_) => std::thread::sleep(std::time::Duration::from_millis(80)),
            }
        }
    });

    let ip = local_lan_ip();
    Ok(WifiServerHandle {
        stop_flag,
        received_files,
        url_display: format!("http://{}:{}", ip, chosen_port),
        pin,
    })
}

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn handle_http_client(mut stream: TcpStream, dest_dir: &Path, expected_pin: &str, rx: &Arc<Mutex<Vec<PathBuf>>>) {
    let mut reader = BufReader::new(&mut stream);
    let mut req_line = String::new();
    if reader.read_line(&mut req_line).is_err() { return; }

    let mut content_len = 0usize;
    let mut boundary = String::new();
    let mut header_pin = String::new();

    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).is_err() || line == "\\r\\n" || line == "\\n" || line.is_empty() { break; }
        let lower = line.to_ascii_lowercase();
        if let Some(v) = lower.strip_prefix("content-length:") {
            content_len = v.trim().parse().unwrap_or(0);
        } else if lower.starts_with("content-type:") {
            if let Some(b_pos) = line.find("boundary=") {
                let raw_b = line[b_pos + 9..].split(';').next().unwrap_or("");
                boundary = raw_b.trim().trim_matches('"').to_string();
            }
        } else if let Some(v) = lower.strip_prefix("x-pin:") {
            header_pin = v.trim().to_string();
        }
    }

    if req_line.starts_with("GET ") {
        let html = "<!DOCTYPE html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>
        <title>Moon+ Reader Wi-Fi Transfer</title>
        <style>body{font-family:sans-serif;background:#0f172a;color:#f8fafc;display:flex;justify-content:center;padding:32px}
        .card{background:#1e293b;padding:28px;border-radius:14px;max-width:460px;width:100%;box-shadow:0 12px 30px rgba(0,0,0,.4)}
        input,button{width:100%;padding:12px;margin:8px 0;border-radius:8px;border:1px solid #334155;box-sizing:border-box}
        button{background:#0284c7;color:#fff;font-weight:bold;border:none;cursor:pointer}</style></head>
        <body><div class='card'><h2>Moon+ Reader Wi-Fi Transfer</h2>
        <p>Upload EPUB, PDF, DOCX, MOBI, FB2, or CBZ directly to your Linux Mint shelf.</p>
        <input id='pin' placeholder='4-digit PIN shown on desktop'/>
        <input id='file' type='file' multiple/>
        <button onclick='up()'>Upload Books</button><div id='st'></div>
        <script>async function up(){
          var f=document.getElementById('file').files, pin=document.getElementById('pin').value.trim();
          var st=document.getElementById('st'); st.textContent='Uploading...';
          for(var i=0;i<f.length;i++){
            var fd=new FormData(); fd.append('book', f[i]);
            var r=await fetch('/upload',{method:'POST',headers:{'X-Pin':pin},body:fd});
            st.textContent=await r.text();
          }
        }</script></div></body></html>";
        let resp = format!("HTTP/1.1 200 OK\\r\\nContent-Type: text/html; charset=utf-8\\r\\nContent-Length: {}\\r\\nConnection: close\\r\\n\\r\\n{}", html.len(), html);
        let _ = stream.write_all(resp.as_bytes());
        return;
    }

    if req_line.starts_with("POST /upload") {
        let max_bytes = 180 * 1024 * 1024;
        if content_len > max_bytes {
            let msg = "File exceeds 180 MB limit.";
            let _ = stream.write_all(format!("HTTP/1.1 413 Payload Too Large\\r\\nContent-Length: {}\\r\\nConnection: close\\r\\n\\r\\n{}", msg.len(), msg).as_bytes());
            return;
        }
        if content_len == 0 {
            let msg = "Empty request body.";
            let _ = stream.write_all(format!("HTTP/1.1 400 Bad Request\\r\\nContent-Length: {}\\r\\nConnection: close\\r\\n\\r\\n{}", msg.len(), msg).as_bytes());
            return;
        }
        let mut body = vec![0u8; content_len];
        if reader.read_exact(&mut body).is_err() { return; }
        if header_pin != expected_pin {
            let msg = "Invalid PIN.";
            let _ = stream.write_all(format!("HTTP/1.1 403 Forbidden\\r\\nContent-Length: {}\\r\\nConnection: close\\r\\n\\r\\n{}", msg.len(), msg).as_bytes());
            return;
        }
        let mut saved_name = String::new();
        if !boundary.is_empty() {
            if let Some(fn_pos) = find_bytes(&body, b"filename=\\"") {
                if let Some(q2) = find_bytes(&body[fn_pos + 10..], b"\\"") {
                    let raw_name = String::from_utf8_lossy(&body[fn_pos + 10..fn_pos + 10 + q2]).to_string();
                    let stripped = raw_name.trim().rsplit(['/', '\\\\']).next().unwrap_or("");
                    let safe = if stripped.is_empty() || stripped == "." || stripped == ".." {
                        "upload.epub".to_string()
                    } else {
                        stripped.to_string()
                    };
                    if let Some(hdr_end) = find_bytes(&body[fn_pos..], b"\\r\\n\\r\\n") {
                        let data_start = fn_pos + hdr_end + 4;
                        let end_search = format!("\\r\\n--{}", boundary).into_bytes();
                        let data_end = if data_start <= body.len() {
                            find_bytes(&body[data_start..], &end_search).map(|e| data_start + e).unwrap_or(body.len())
                        } else {
                            data_start
                        };
                        if data_end >= data_start && data_end <= body.len() {
                            let out_p = dest_dir.join(&safe);
                            if fs::write(&out_p, &body[data_start..data_end]).is_ok() {
                                saved_name = safe;
                                if let Ok(mut list) = rx.lock() { list.push(out_p); }
                            }
                        }
                    }
                }
            }
        }
        let msg = if saved_name.is_empty() { "Upload parse error.".to_string() } else { format!("Uploaded {} cleanly!", saved_name) };
        let _ = stream.write_all(format!("HTTP/1.1 200 OK\\r\\nContent-Length: {}\\r\\nConnection: close\\r\\n\\r\\n{}", msg.len(), msg).as_bytes());
    }
}
`;
