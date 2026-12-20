export const RUST_RENDERER_RS = `use serde_json::json;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use crate::formats::{BookChapter, ChapterContent};
use crate::library::{
    apply_eye_care_hex, cache_dir, resolve_theme_rgb, Highlight, InkStroke, PdfShape,
    ReaderSettings, ReplaceRule,
};

fn path_to_file_url(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let mut out = String::from("file://");
    for b in raw.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(*b, b'/' | b'-' | b'_' | b'.' | b'~') {
            out.push(*b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn apply_rules_to_text_segment(seg: &str, rules: &[ReplaceRule]) -> String {
    let mut out = seg.to_string();
    for r in rules {
        if r.enabled && !r.find.is_empty() {
            out = out.replace(&r.find, &r.replace);
        }
    }
    out
}

fn apply_text_rules_html(input: &str, rules: &[ReplaceRule]) -> String {
    if !rules.iter().any(|r| r.enabled && !r.find.is_empty()) {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut text_buf = String::new();
    let mut in_tag = false;
    for ch in input.chars() {
        if ch == '<' && !in_tag {
            if !text_buf.is_empty() {
                out.push_str(&apply_rules_to_text_segment(&text_buf, rules));
                text_buf.clear();
            }
            in_tag = true;
            out.push(ch);
        } else if ch == '>' && in_tag {
            in_tag = false;
            out.push(ch);
        } else if in_tag {
            out.push(ch);
        } else {
            text_buf.push(ch);
        }
    }
    if !text_buf.is_empty() {
        out.push_str(&apply_rules_to_text_segment(&text_buf, rules));
    }
    out
}

fn split_head_and_body(raw: &str) -> (String, String) {
    let lower = raw.to_ascii_lowercase();
    let head_inner = if let (Some(hs), Some(he)) = (lower.find("<head"), lower.find("</head>")) {
        if let Some(gt) = lower.get(hs..).and_then(|s| s.find('>')) {
            let start = hs + gt + 1;
            if start < he { raw.get(start..he).unwrap_or("").to_string() } else { String::new() }
        } else { String::new() }
    } else { String::new() };

    let body_inner = if let (Some(bs), Some(be)) = (lower.find("<body"), lower.rfind("</body>")) {
        if let Some(gt) = lower.get(bs..).and_then(|s| s.find('>')) {
            let start = bs + gt + 1;
            if start < be { raw.get(start..be).unwrap_or(raw).to_string() } else { raw.to_string() }
        } else { raw.to_string() }
    } else { raw.to_string() };

    (head_inner, body_inner)
}

fn resolve_texture_css(settings: &ReaderSettings) -> String {
    let op = (settings.texture_opacity.clamp(5, 85) as f32) / 100.0;
    let bg_rule = match settings.bg_texture.as_str() {
        "Old Parchment" => "background-image: radial-gradient(circle at 20% 30%, rgba(160,120,60,0.16), transparent 60%), repeating-linear-gradient(45deg, rgba(139,90,43,0.04) 0px, rgba(139,90,43,0.04) 2px, transparent 2px, transparent 9px);".to_string(),
        "Warm Leather" => "background-image: radial-gradient(rgba(92,56,28,0.18) 1px, transparent 1px), radial-gradient(rgba(60,34,14,0.12) 1px, transparent 1px); background-size: 16px 16px; background-position: 0 0, 8px 8px;".to_string(),
        "Light Wood Grain" => "background-image: repeating-linear-gradient(90deg, rgba(139,90,43,0.06) 0px, rgba(139,90,43,0.02) 18px, rgba(180,130,70,0.08) 36px);".to_string(),
        "Starry Night" => "background-image: radial-gradient(1.5px 1.5px at 20px 30px, #ffffff, transparent), radial-gradient(1px 1px at 90px 140px, #cbd5e1, transparent), radial-gradient(2px 2px at 180px 70px, #fef08a, transparent); background-size: 240px 200px;".to_string(),
        "Custom Image" if !settings.custom_bg_image.trim().is_empty() && Path::new(settings.custom_bg_image.trim()).exists() => {
            let furl = path_to_file_url(Path::new(settings.custom_bg_image.trim()));
            format!("background-image: url('{}'); background-size: cover; background-position: center;", furl)
        }
        _ => return "display: none;".to_string(),
    };
    format!("display: block; opacity: {:.2}; {}", op, bg_rule)
}

pub fn write_reader_document(
    chapter: &BookChapter,
    chapter_idx: usize,
    settings: &ReaderSettings,
    rules: &[ReplaceRule],
    highlights: &[Highlight],
    ink_strokes: &[InkStroke],
    pdf_shapes: &[PdfShape],
    footnotes: &HashMap<String, String>,
    search_term: &str,
    initial_char_offset: usize,
    initial_dom_anchor: &str,
    initial_fragment: &str,
    zoom: f64,
    active_pdf_tool: &str,
) -> PathBuf {
    let out_dir = cache_dir();
    let _ = fs::create_dir_all(&out_dir);
    let out_path = out_dir.join("active_view.html");

    let (raw_bg, raw_fg) = resolve_theme_rgb(settings);
    let bg_hex = apply_eye_care_hex(raw_bg, settings.brightness, settings.blue_light_filter);
    let fg_hex = apply_eye_care_hex(raw_fg, settings.brightness, settings.blue_light_filter);

    let custom_font_css = if !settings.custom_font_path.trim().is_empty()
        && Path::new(settings.custom_font_path.trim()).exists()
    {
        let furl = path_to_file_url(Path::new(settings.custom_font_path.trim()));
        format!(
            "@font-face {{ font-family: 'MoonCustomFont'; src: url('{}'); }}",
            furl
        )
    } else {
        String::new()
    };

    let chosen_font = if !settings.custom_font_path.trim().is_empty()
        && Path::new(settings.custom_font_path.trim()).exists()
    {
        "'MoonCustomFont', serif".to_string()
    } else {
        match settings.font_family.as_str() {
            "Sans" => "sans-serif".to_string(),
            "Georgia" => "Georgia, serif".to_string(),
            "Liberation Serif" => "'Liberation Serif', serif".to_string(),
            "Ubuntu" => "Ubuntu, sans-serif".to_string(),
            "Monospace" => "monospace".to_string(),
            _ => "serif".to_string(),
        }
    };

    let html = match &chapter.content {
        ChapterContent::PdfPage(page_data) if !settings.pdf_reflow => render_pdf_page_html(
            page_data,
            settings,
            highlights,
            ink_strokes,
            pdf_shapes,
            search_term,
            &bg_hex,
            &fg_hex,
            zoom,
            active_pdf_tool,
        ),
        ChapterContent::LazyImage(lazy_img) => render_image_page_html(&lazy_img.image_path, &bg_hex, zoom),
        ChapterContent::ImagePath(img_path) => render_image_page_html(img_path, &bg_hex, zoom),
        ChapterContent::PdfPage(page_data) => render_rich_html_doc(
            &page_data.reflow_html,
            page_data.image_path.parent(),
            chapter_idx,
            settings,
            rules,
            highlights,
            footnotes,
            search_term,
            initial_char_offset,
            initial_dom_anchor,
            initial_fragment,
            &bg_hex,
            &fg_hex,
            &custom_font_css,
            &chosen_font,
        ),
        ChapterContent::HtmlFile { path, .. } => {
            let raw = fs::read_to_string(path).unwrap_or_else(|_| "<p>Could not read chapter.</p>".to_string());
            let base = path.parent().map(|p| p.to_path_buf());
            render_rich_html_doc(
                &raw,
                base.as_deref(),
                chapter_idx,
                settings,
                rules,
                highlights,
                footnotes,
                search_term,
                initial_char_offset,
                initial_dom_anchor,
                initial_fragment,
                &bg_hex,
                &fg_hex,
                &custom_font_css,
                &chosen_font,
            )
        }
        ChapterContent::HtmlInline { html, base_dir, .. } => render_rich_html_doc(
            html,
            base_dir.as_deref(),
            chapter_idx,
            settings,
            rules,
            highlights,
            footnotes,
            search_term,
            initial_char_offset,
            initial_dom_anchor,
            initial_fragment,
            &bg_hex,
            &fg_hex,
            &custom_font_css,
            &chosen_font,
        ),
    };

    let _ = fs::write(&out_path, html);
    out_path
}

fn render_image_page_html(img_path: &Path, bg_hex: &str, zoom: f64) -> String {
    let w_pct = (zoom * 92.0).clamp(35.0, 260.0);
    format!(
        "<!DOCTYPE html><html><head><meta charset='utf-8'><style>
        body {{ margin:0; padding:16px; background:{bg}; display:flex; justify-content:center; align-items:flex-start; }}
        img {{ width:{w}%; height:auto; box-shadow: 0 6px 24px rgba(0,0,0,0.35); user-select:none; }}
        </style></head><body><img decoding='async' src='{p}' /></body></html>",
        bg = bg_hex, w = w_pct, p = path_to_file_url(img_path)
    )
}

fn render_pdf_page_html(
    page: &crate::formats::PdfPageData,
    settings: &ReaderSettings,
    highlights: &[Highlight],
    ink_strokes: &[InkStroke],
    pdf_shapes: &[PdfShape],
    search_term: &str,
    bg_hex: &str,
    fg_hex: &str,
    zoom: f64,
    active_pdf_tool: &str,
) -> String {
    let spans_json = serde_json::to_string(&page.spans).unwrap_or_else(|_| "[]".to_string());
    let links_json = serde_json::to_string(&page.links).unwrap_or_else(|_| "[]".to_string());
    let page_hls: Vec<&Highlight> = highlights.iter().filter(|h| h.chapter == page.page_num.saturating_sub(1)).collect();
    let hls_json = serde_json::to_string(&page_hls).unwrap_or_else(|_| "[]".to_string());
    let page_ink: Vec<&InkStroke> = ink_strokes.iter().filter(|s| s.page == page.page_num.saturating_sub(1)).collect();
    let ink_json = serde_json::to_string(&page_ink).unwrap_or_else(|_| "[]".to_string());
    let page_shapes: Vec<&PdfShape> = pdf_shapes.iter().filter(|s| s.page == page.page_num.saturating_sub(1)).collect();
    let shapes_json = serde_json::to_string(&page_shapes).unwrap_or_else(|_| "[]".to_string());
    let search_json = serde_json::to_string(search_term).unwrap_or_else(|_| "\\"\\"".to_string());

    let (cx0, cy0, cx1, cy1) = page.crop_box;
    let crop_style = if settings.pdf_auto_crop && (cx1 - cx0) > 0.2 && (cy1 - cy0) > 0.2 {
        let sx = 1.0 / (cx1 - cx0);
        let sy = 1.0 / (cy1 - cy0);
        let scale = sx.min(sy).min(2.2);
        format!("transform-origin: top left; transform: scale({s:.3}) translate({tx:.2}%, {ty:.2}%);", s = scale, tx = -cx0 * 100.0, ty = -cy0 * 100.0)
    } else { String::new() };

    let width_px = (820.0 * zoom).clamp(360.0, 2400.0);
    let dark_invert = if fg_hex.to_ascii_lowercase().starts_with("#e")
        || fg_hex.to_ascii_lowercase().starts_with("#b")
        || fg_hex.to_ascii_lowercase().starts_with("#f")
    { "filter: invert(0.92) hue-rotate(180deg);" } else { "" };
    let draw_mode = active_pdf_tool != "select";

    format!(
        "<!DOCTYPE html><html><head><meta charset='utf-8'><style>
        * {{ box-sizing: border-box; }}
        body {{ margin:0; padding:18px; background:{bg}; color:{fg}; display:flex; justify-content:center; overflow:auto; }}
        #pdf-clip {{ width:{w:.0}px; overflow:hidden; box-shadow: 0 8px 28px rgba(0,0,0,0.32); background:#fff; border-radius:3px; }}
        #pdf-stage {{ position:relative; width:100%; {crop} {inv} }}
        #pdf-img {{ display:block; width:100%; height:auto; user-select:none; pointer-events:none; }}
        #text-layer {{ position:absolute; inset:0; z-index:2; user-select:text; }}
        #link-layer {{ position:absolute; inset:0; z-index:3; pointer-events:none; }}
        .pdf-link {{ position:absolute; pointer-events:auto; cursor:pointer; background:rgba(59,130,246,0.08); border-bottom:1px dashed rgba(37,99,235,0.45); }}
        .pdf-link:hover {{ background:rgba(59,130,246,0.22); }}
        .pdf-note-btn {{ position:absolute; pointer-events:auto; cursor:pointer; width:26px; height:26px; background:transparent; }}
        #pdf-note-pop {{ display:none; position:fixed; left:24px; right:24px; bottom:24px; max-width:520px; margin:auto; padding:14px 16px; border-radius:10px; background:#fef9c3; color:#1e293b; border:1px solid #eab308; box-shadow:0 12px 32px rgba(0,0,0,0.28); z-index:999; font-family:sans-serif; font-size:14px; line-height:1.45; }}
        .pdf-span {{ position:absolute; color:transparent; cursor:text; white-space:pre; line-height:1; font-family:sans-serif; }}
        .pdf-span::selection {{ background: rgba(56, 189, 248, 0.35); }}
        .pdf-hl {{ position:absolute; z-index:1; pointer-events:none; mix-blend-mode:multiply; }}
        .pdf-search {{ position:absolute; z-index:1; pointer-events:none; background:rgba(250, 204, 21, 0.55); border:1px solid #eab308; }}
        #draw-canvas {{ position:absolute; inset:0; width:100%; height:100%; z-index:5; pointer-events:{pe}; cursor:{cur}; }}
        </style></head><body>
        <div id='pdf-clip'><div id='pdf-stage'>
          <img id='pdf-img' decoding='async' src='{img}' />
          <div id='hl-layer'></div>
          <div id='text-layer'></div>
          <div id='link-layer'></div>
          <canvas id='draw-canvas'></canvas>
        </div></div>
        <div id='pdf-note-pop'><div id='pdf-note-body'></div><button id='pdf-note-close' style='margin-top:8px;padding:3px 10px;cursor:pointer;'>Close</button></div>
        <script>
        var SPANS = {spans};
        var LINKS = {links};
        var HLS = {hls};
        var STROKES = {strokes};
        var SHAPES = {shapes};
        var SEARCH = {search};
        var PAGE_IDX = {pidx};
        var ACTIVE_TOOL = {tool_json};
        var currentColor = '#dc2626';
        var currentWidth = 2.5;
        var drawing = false;
        var activePts = [];
        var shapeStart = null;

        function sendMsg(obj) {{ document.title = 'MOON:' + JSON.stringify(obj); }}

        function buildPdfLayers() {{
          var tl = document.getElementById('text-layer');
          var hl = document.getElementById('hl-layer');
          var ll = document.getElementById('link-layer');
          tl.innerHTML = ''; hl.innerHTML = ''; ll.innerHTML = '';
          var tlFrag = document.createDocumentFragment();
          var hlFrag = document.createDocumentFragment();
          var llFrag = document.createDocumentFragment();
          var q = (SEARCH || '').toLowerCase();
          var spanLimit = Math.min(SPANS.length, 3000);
          for (var i = 0; i < spanLimit; i++) {{
            var sp = SPANS[i];
            if (!sp.text || !sp.text.trim()) continue;
            var el = document.createElement('span');
            el.className = 'pdf-span';
            el.textContent = sp.text + ' ';
            el.style.left = (sp.x0 * 100) + '%'; el.style.top = (sp.y0 * 100) + '%';
            el.style.width = ((sp.x1 - sp.x0) * 100) + '%'; el.style.height = ((sp.y1 - sp.y0) * 100) + '%';
            el.style.fontSize = Math.max(8, (sp.y1 - sp.y0) * 1050) + 'px';
            tlFrag.appendChild(el);
            if (q && sp.text.toLowerCase().indexOf(q) !== -1) {{
              var sb = document.createElement('div'); sb.className = 'pdf-search';
              sb.style.left = (sp.x0 * 100) + '%'; sb.style.top = (sp.y0 * 100) + '%';
              sb.style.width = ((sp.x1 - sp.x0) * 100) + '%'; sb.style.height = ((sp.y1 - sp.y0) * 100) + '%';
              hlFrag.appendChild(sb);
            }}
          }}
          for (var l = 0; l < LINKS.length; l++) {{
            (function(lk) {{
              var a = document.createElement('div'); a.className = 'pdf-link';
              a.style.left = (lk.x0 * 100) + '%'; a.style.top = (lk.y0 * 100) + '%';
              a.style.width = Math.max(1.5, (lk.x1 - lk.x0) * 100) + '%';
              a.style.height = Math.max(1.5, (lk.y1 - lk.y0) * 100) + '%';
              a.title = lk.uri || ('Go to page ' + ((lk.target_page || 0) + 1));
              a.addEventListener('click', function(ev) {{
                ev.stopPropagation();
                if (lk.uri) sendMsg({{ cmd: 'open_uri', uri: lk.uri }});
                else if (lk.target_page !== null && lk.target_page !== undefined) sendMsg({{ cmd: 'goto_page_idx', idx: lk.target_page }});
              }});
              llFrag.appendChild(a);
            }})(LINKS[l]);
          }}
          for (var j = 0; j < HLS.length; j++) {{
            var h = HLS[j]; if (!h.pdf_rect) continue;
            var r = h.pdf_rect;
            var box = document.createElement('div'); box.className = 'pdf-hl';
            var cmap = {{ yellow:'rgba(253,224,71,0.52)', green:'rgba(134,239,172,0.52)', blue:'rgba(147,197,253,0.52)', pink:'rgba(249,168,212,0.52)', purple:'rgba(216,180,254,0.52)' }};
            box.style.background = cmap[h.color] || cmap.yellow;
            box.style.left = (r[0] * 100) + '%'; box.style.top = (r[1] * 100) + '%';
            box.style.width = ((r[2] - r[0]) * 100) + '%'; box.style.height = ((r[3] - r[1]) * 100) + '%';
            hlFrag.appendChild(box);
          }}
          for (var k = 0; k < SHAPES.length; k++) {{
            (function(sh) {{
              if (sh.kind !== 'note' || !sh.label) return;
              var nb = document.createElement('div'); nb.className = 'pdf-note-btn';
              nb.style.left = (sh.rect[0] * 100) + '%'; nb.style.top = (sh.rect[1] * 100) + '%';
              nb.title = sh.label;
              nb.addEventListener('click', function(ev) {{
                ev.stopPropagation();
                document.getElementById('pdf-note-body').textContent = sh.label;
                document.getElementById('pdf-note-pop').style.display = 'block';
              }});
              llFrag.appendChild(nb);
            }})(SHAPES[k]);
          }}
          tl.appendChild(tlFrag);
          hl.appendChild(hlFrag);
          ll.appendChild(llFrag);
          drawOverlay();
        }}

        function drawOverlay() {{
          var cvs = document.getElementById('draw-canvas');
          var img = document.getElementById('pdf-img');
          if (!img.clientWidth || !img.clientHeight) return;
          cvs.width = img.clientWidth; cvs.height = img.clientHeight;
          var ctx = cvs.getContext('2d');
          ctx.clearRect(0, 0, cvs.width, cvs.height);

          for (var s = 0; s < STROKES.length; s++) {{
            var st = STROKES[s]; if (!st.points || st.points.length < 2) continue;
            ctx.beginPath(); ctx.strokeStyle = st.color; ctx.lineWidth = st.width;
            ctx.lineCap = 'round'; ctx.lineJoin = 'round';
            ctx.moveTo(st.points[0][0] * cvs.width, st.points[0][1] * cvs.height);
            for (var p = 1; p < st.points.length; p++) ctx.lineTo(st.points[p][0] * cvs.width, st.points[p][1] * cvs.height);
            ctx.stroke();
          }}

          for (var k = 0; k < SHAPES.length; k++) {{
            var sh = SHAPES[k];
            var x0 = sh.rect[0] * cvs.width, y0 = sh.rect[1] * cvs.height;
            var x1 = sh.rect[2] * cvs.width, y1 = sh.rect[3] * cvs.height;
            ctx.strokeStyle = sh.color || '#dc2626';
            ctx.lineWidth = sh.width || 2.5;
            if (sh.kind === 'rect') {{
              ctx.strokeRect(Math.min(x0,x1), Math.min(y0,y1), Math.abs(x1-x0), Math.abs(y1-y0));
            }} else if (sh.kind === 'circle') {{
              ctx.beginPath();
              ctx.ellipse((x0+x1)/2, (y0+y1)/2, Math.abs(x1-x0)/2, Math.abs(y1-y0)/2, 0, 0, Math.PI*2);
              ctx.stroke();
            }} else if (sh.kind === 'line' || sh.kind === 'arrow') {{
              ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
              if (sh.kind === 'arrow') {{
                var ang = Math.atan2(y1 - y0, x1 - x0);
                ctx.beginPath();
                ctx.moveTo(x1, y1);
                ctx.lineTo(x1 - 12 * Math.cos(ang - Math.PI/6), y1 - 12 * Math.sin(ang - Math.PI/6));
                ctx.moveTo(x1, y1);
                ctx.lineTo(x1 - 12 * Math.cos(ang + Math.PI/6), y1 - 12 * Math.sin(ang + Math.PI/6));
                ctx.stroke();
              }}
            }} else if (sh.kind === 'stamp') {{
              ctx.save();
              ctx.fillStyle = 'rgba(220,38,38,0.12)';
              ctx.fillRect(x0, y0, 128, 34);
              ctx.strokeRect(x0, y0, 128, 34);
              ctx.fillStyle = sh.color || '#dc2626';
              ctx.font = 'bold 14px sans-serif';
              ctx.fillText(sh.label || 'APPROVED', x0 + 12, y0 + 22);
              ctx.restore();
            }} else if (sh.kind === 'note') {{
              ctx.save();
              ctx.fillStyle = '#fde047';
              ctx.fillRect(x0, y0, 26, 26);
              ctx.strokeStyle = '#ca8a04';
              ctx.strokeRect(x0, y0, 26, 26);
              if (sh.label) {{
                ctx.fillStyle = '#1e293b'; ctx.font = '12px sans-serif';
                ctx.fillText(sh.label.slice(0, 32), x0 + 30, y0 + 18);
              }}
              ctx.restore();
            }}
          }}
        }}

        window.setPdfTool = function(tool, color, width) {{
          ACTIVE_TOOL = tool || 'select';
          if (color) currentColor = color;
          if (width) currentWidth = width;
          var cvs = document.getElementById('draw-canvas');
          var act = ACTIVE_TOOL !== 'select';
          cvs.style.pointerEvents = act ? 'auto' : 'none';
          cvs.style.cursor = act ? 'crosshair' : 'default';
        }};

        var cvs = document.getElementById('draw-canvas');
        cvs.addEventListener('mousedown', function(e) {{
          if (ACTIVE_TOOL === 'select') return;
          drawing = true;
          var r = cvs.getBoundingClientRect();
          var nx = (e.clientX - r.left) / r.width, ny = (e.clientY - r.top) / r.height;
          if (ACTIVE_TOOL === 'ink' || ACTIVE_TOOL === 'highlighter') activePts = [[nx, ny]];
          else shapeStart = [nx, ny];
        }});
        cvs.addEventListener('mousemove', function(e) {{
          if (!drawing) return;
          var r = cvs.getBoundingClientRect();
          var nx = (e.clientX - r.left) / r.width, ny = (e.clientY - r.top) / r.height;
          if (ACTIVE_TOOL === 'ink' || ACTIVE_TOOL === 'highlighter') {{
            activePts.push([nx, ny]);
            var ctx = cvs.getContext('2d'), n = activePts.length;
            if (n >= 2) {{
              ctx.beginPath(); ctx.strokeStyle = currentColor; ctx.lineWidth = currentWidth; ctx.lineCap = 'round';
              ctx.moveTo(activePts[n-2][0]*cvs.width, activePts[n-2][1]*cvs.height);
              ctx.lineTo(nx*cvs.width, ny*cvs.height); ctx.stroke();
            }}
          }}
        }});
        window.addEventListener('mouseup', function(e) {{
          if (!drawing) return;
          drawing = false;
          var r = cvs.getBoundingClientRect();
          var nx = (e.clientX - r.left) / r.width, ny = (e.clientY - r.top) / r.height;
          if ((ACTIVE_TOOL === 'ink' || ACTIVE_TOOL === 'highlighter') && activePts.length >= 2) {{
            var st = {{ page: PAGE_IDX, color: currentColor, width: currentWidth, points: activePts }};
            STROKES.push(st);
            sendMsg({{ cmd: 'ink_add', stroke: st }});
          }} else if (shapeStart) {{
            var rect = [shapeStart[0], shapeStart[1], nx, ny];
            if (ACTIVE_TOOL === 'stamp' || ACTIVE_TOOL === 'note') {{
              sendMsg({{ cmd: 'shape_prompt', kind: ACTIVE_TOOL, color: currentColor, rect: rect }});
            }} else {{
              var sh = {{ page: PAGE_IDX, kind: ACTIVE_TOOL, color: currentColor, width: currentWidth, label: '', rect: rect }};
              SHAPES.push(sh); drawOverlay();
              sendMsg({{ cmd: 'shape_add', shape: sh }});
            }}
          }}
          activePts = []; shapeStart = null;
        }});

        document.addEventListener('mouseup', function(e) {{
          if (ACTIVE_TOOL !== 'select') return;
          if (e.target.closest && (e.target.closest('#pdf-note-pop') || e.target.closest('.pdf-note-btn') || e.target.closest('.pdf-link'))) return;
          var sel = window.getSelection();
          var txt = sel ? sel.toString().trim() : '';
          if (txt.length > 0 && sel.rangeCount > 0) {{
            var rng = sel.getRangeAt(0);
            var stR = document.getElementById('pdf-stage').getBoundingClientRect();
            var r = rng.getBoundingClientRect();
            sendMsg({{ cmd: 'selection', text: txt, start: 0, end: txt.length, pdf_rect: [(r.left-stR.left)/stR.width, (r.top-stR.top)/stR.height, (r.right-stR.left)/stR.width, (r.bottom-stR.top)/stR.height] }});
          }} else {{
            var ratio = e.clientX / Math.max(1, window.innerWidth);
            if (ratio < 0.25) sendMsg({{ cmd: 'tap_prev' }});
            else if (ratio > 0.75) sendMsg({{ cmd: 'tap_next' }});
            else sendMsg({{ cmd: 'tap_center' }});
          }}
        }});

        document.addEventListener('wheel', function(e) {{
          if (e.ctrlKey) {{
            e.preventDefault();
            sendMsg({{ cmd: 'zoom_delta', delta: e.deltaY < 0 ? 1 : -1 }});
          }}
        }}, {{ passive: false }});
        document.getElementById('pdf-note-close').addEventListener('click', function() {{
          document.getElementById('pdf-note-pop').style.display = 'none';
        }});
        document.getElementById('pdf-img').addEventListener('load', buildPdfLayers);
        if (document.getElementById('pdf-img').complete) buildPdfLayers();
        window.addEventListener('resize', drawOverlay);
        </script></body></html>",
        bg = bg_hex, fg = fg_hex, w = width_px, crop = crop_style, inv = dark_invert,
        pe = if draw_mode { "auto" } else { "none" }, cur = if draw_mode { "crosshair" } else { "default" },
        img = path_to_file_url(&page.image_path), spans = spans_json, links = links_json,
        hls = hls_json, strokes = ink_json, shapes = shapes_json, search = search_json,
        pidx = page.page_num.saturating_sub(1), tool_json = json!(active_pdf_tool)
    )
}

pub fn pdf_slot_payload_js(
    page: &crate::formats::PdfPageData,
    settings: &ReaderSettings,
    highlights: &[Highlight],
) -> String {
    let idx = page.page_num.saturating_sub(1);
    let img_url = path_to_file_url(&page.image_path);
    let spans_json = serde_json::to_string(&page.spans).unwrap_or_else(|_| "[]".to_string());
    let links_json = serde_json::to_string(&page.links).unwrap_or_else(|_| "[]".to_string());
    let page_hls: Vec<&Highlight> = highlights.iter().filter(|h| h.chapter == idx).collect();
    let hls_json = serde_json::to_string(&page_hls).unwrap_or_else(|_| "[]".to_string());
    let (cx0, cy0, cx1, cy1) = page.crop_box;
    let crop_style = if settings.pdf_auto_crop && (cx1 - cx0) > 0.2 && (cy1 - cy0) > 0.2 {
        let sx = 1.0 / (cx1 - cx0);
        let sy = 1.0 / (cy1 - cy0);
        let scale = sx.min(sy).min(2.2);
        format!("transform-origin: top left; transform: scale({s:.3}) translate({tx:.2}%, {ty:.2}%);", s = scale, tx = -cx0 * 100.0, ty = -cy0 * 100.0)
    } else { String::new() };
    format!(
        "if(window.moonFillPdfSlot) window.moonFillPdfSlot({}, {}, {}, {}, {}, {});",
        idx,
        json!(img_url),
        spans_json,
        links_json,
        hls_json,
        json!(crop_style),
    )
}

pub fn write_pdf_scroll_shell(
    total_pages: usize,
    initial_page_idx: usize,
    settings: &ReaderSettings,
    zoom: f64,
    search_term: &str,
) -> PathBuf {
    let out_dir = cache_dir();
    let _ = fs::create_dir_all(&out_dir);
    let out_path = out_dir.join("active_pdf_scroll.html");

    let (raw_bg, raw_fg) = resolve_theme_rgb(settings);
    let bg_hex = apply_eye_care_hex(raw_bg, settings.brightness, settings.blue_light_filter);
    let fg_hex = apply_eye_care_hex(raw_fg, settings.brightness, settings.blue_light_filter);
    let width_px = (820.0 * zoom).clamp(360.0, 2400.0);
    let est_h = (width_px * 1.294).round();
    let dark_invert = if fg_hex.to_ascii_lowercase().starts_with("#e")
        || fg_hex.to_ascii_lowercase().starts_with("#b")
        || fg_hex.to_ascii_lowercase().starts_with("#f")
    { "filter: invert(0.92) hue-rotate(180deg);" } else { "" };
    let search_json = serde_json::to_string(search_term).unwrap_or_else(|_| "\\"\\"".to_string());

    let mut slots_html = String::with_capacity(total_pages * 64);
    for i in 0..total_pages {
        slots_html.push_str(&format!(
            "<div class='pdf-slot' id='ps-{i}' data-idx='{i}'><div class='pdf-ph'>Page {p}</div></div>",
            i = i,
            p = i + 1
        ));
    }

    let html = format!(
        "<!DOCTYPE html><html><head><meta charset='utf-8'><style>
        * {{ box-sizing: border-box; }}
        body {{ margin:0; padding:18px 12px 48px 12px; background:{bg}; color:{fg}; display:flex; flex-direction:column; align-items:center; gap:16px; }}
        .pdf-slot {{ width:{w:.0}px; min-height:{h:.0}px; background:#fff; border-radius:3px; box-shadow:0 6px 24px rgba(0,0,0,0.28); overflow:hidden; position:relative; }}
        .pdf-ph {{ display:flex; align-items:center; justify-content:center; height:{h:.0}px; color:#64748b; font-family:sans-serif; font-size:14px; background:#f8fafc; }}
        .pdf-stage {{ position:relative; width:100%; {inv} }}
        .pdf-img {{ display:block; width:100%; height:auto; user-select:none; pointer-events:none; }}
        .text-layer {{ position:absolute; inset:0; z-index:2; user-select:text; }}
        .link-layer {{ position:absolute; inset:0; z-index:3; pointer-events:none; }}
        .hl-layer {{ position:absolute; inset:0; z-index:1; pointer-events:none; }}
        .pdf-span {{ position:absolute; color:transparent; cursor:text; white-space:pre; line-height:1; font-family:sans-serif; }}
        .pdf-span::selection {{ background: rgba(56, 189, 248, 0.35); }}
        .pdf-link {{ position:absolute; pointer-events:auto; cursor:pointer; background:rgba(59,130,246,0.08); border-bottom:1px dashed rgba(37,99,235,0.45); }}
        .pdf-hl {{ position:absolute; z-index:1; pointer-events:none; mix-blend-mode:multiply; }}
        .pdf-search {{ position:absolute; z-index:1; pointer-events:none; background:rgba(250, 204, 21, 0.55); border:1px solid #eab308; }}
        </style></head><body>{slots}
        <script>
        var TOTAL = {total};
        var SEARCH = {search};
        var INIT_IDX = {init_idx};
        var loadedSlots = {{}};
        var pendingSlots = {{}};
        var curVisibleIdx = INIT_IDX;
        var scrollTimer = null;
        var metricTimer = null;
        var lastReportedIdx = -1;

        function sendMsg(obj) {{ document.title = 'MOON:' + JSON.stringify(obj); }}

        function requestSlot(idx) {{
          if (idx < 0 || idx >= TOTAL || loadedSlots[idx] || pendingSlots[idx]) return;
          pendingSlots[idx] = true;
          sendMsg({{ cmd: 'pdf_slot_need', idx: idx }});
        }}

        function unloadDistantSlots(center) {{
          for (var key in loadedSlots) {{
            var k = parseInt(key, 10);
            if (Math.abs(k - center) > 3) {{
              var el = document.getElementById('ps-' + k);
              if (el) {{
                var hh = el.offsetHeight;
                if (hh > 100) el.style.height = hh + 'px';
                el.innerHTML = '';
                var ph = document.createElement('div');
                ph.className = 'pdf-ph';
                ph.textContent = 'Page ' + (k + 1);
                el.appendChild(ph);
              }}
              delete loadedSlots[key];
            }}
          }}
        }}

        function findVisibleCenterIdx() {{
          var midY = window.innerHeight * 0.45;
          var best = curVisibleIdx;
          var bestDist = 1e12;
          var slots = document.getElementsByClassName('pdf-slot');
          for (var i = 0; i < slots.length; i++) {{
            var r = slots[i].getBoundingClientRect();
            if (r.bottom < -200 || r.top > window.innerHeight + 200) continue;
            var d = Math.abs((r.top + r.bottom) * 0.5 - midY);
            if (d < bestDist) {{ bestDist = d; best = i; }}
          }}
          return best;
        }}

        function syncVisibleSlots() {{
          var center = findVisibleCenterIdx();
          curVisibleIdx = center;
          requestSlot(center);
          requestSlot(center + 1);
          requestSlot(center - 1);
          unloadDistantSlots(center);
          if (center !== lastReportedIdx) {{
            if (metricTimer) clearTimeout(metricTimer);
            metricTimer = setTimeout(function() {{
              lastReportedIdx = curVisibleIdx;
              sendMsg({{ cmd: 'pdf_scroll_metrics', page_idx: curVisibleIdx, total: TOTAL }});
            }}, 180);
          }}
        }}

        window.moonFillPdfSlot = function(idx, imgUrl, spans, links, hls, cropStyle) {{
          delete pendingSlots[idx];
          if (Math.abs(idx - curVisibleIdx) > 5) return;
          var slot = document.getElementById('ps-' + idx);
          if (!slot) return;
          loadedSlots[idx] = true;
          var stage = document.createElement('div');
          stage.className = 'pdf-stage';
          if (cropStyle) stage.setAttribute('style', cropStyle);
          var img = document.createElement('img');
          img.className = 'pdf-img';
          img.decoding = 'async';
          img.loading = 'lazy';
          img.src = imgUrl;
          img.onload = function() {{
            slot.style.height = '';
            slot.style.minHeight = '0';
          }};
          var hl = document.createElement('div'); hl.className = 'hl-layer';
          var tl = document.createElement('div'); tl.className = 'text-layer';
          var ll = document.createElement('div'); ll.className = 'link-layer';
          var tlFrag = document.createDocumentFragment();
          var hlFrag = document.createDocumentFragment();
          var llFrag = document.createDocumentFragment();
          var q = (SEARCH || '').toLowerCase();
          var limit = Math.min(spans.length, 3000);
          for (var i = 0; i < limit; i++) {{
            var sp = spans[i];
            if (!sp.text || !sp.text.trim()) continue;
            var el = document.createElement('span');
            el.className = 'pdf-span';
            el.textContent = sp.text + ' ';
            el.style.left = (sp.x0 * 100) + '%'; el.style.top = (sp.y0 * 100) + '%';
            el.style.width = ((sp.x1 - sp.x0) * 100) + '%'; el.style.height = ((sp.y1 - sp.y0) * 100) + '%';
            el.style.fontSize = Math.max(8, (sp.y1 - sp.y0) * 1050) + 'px';
            tlFrag.appendChild(el);
            if (q && sp.text.toLowerCase().indexOf(q) !== -1) {{
              var sb = document.createElement('div'); sb.className = 'pdf-search';
              sb.style.left = (sp.x0 * 100) + '%'; sb.style.top = (sp.y0 * 100) + '%';
              sb.style.width = ((sp.x1 - sp.x0) * 100) + '%'; sb.style.height = ((sp.y1 - sp.y0) * 100) + '%';
              hlFrag.appendChild(sb);
            }}
          }}
          for (var l = 0; l < links.length; l++) {{
            (function(lk) {{
              var a = document.createElement('div'); a.className = 'pdf-link';
              a.style.left = (lk.x0 * 100) + '%'; a.style.top = (lk.y0 * 100) + '%';
              a.style.width = Math.max(1.5, (lk.x1 - lk.x0) * 100) + '%';
              a.style.height = Math.max(1.5, (lk.y1 - lk.y0) * 100) + '%';
              a.title = lk.uri || '';
              a.addEventListener('click', function(ev) {{
                ev.stopPropagation();
                if (lk.uri) sendMsg({{ cmd: 'open_uri', uri: lk.uri }});
              }});
              llFrag.appendChild(a);
            }})(links[l]);
          }}
          var cmap = {{ yellow:'rgba(253,224,71,0.52)', green:'rgba(134,239,172,0.52)', blue:'rgba(147,197,253,0.52)', pink:'rgba(249,168,212,0.52)', purple:'rgba(216,180,254,0.52)' }};
          for (var j = 0; j < hls.length; j++) {{
            var h = hls[j]; if (!h.pdf_rect) continue;
            var r = h.pdf_rect;
            var bx = document.createElement('div'); bx.className = 'pdf-hl';
            bx.style.background = cmap[h.color] || cmap.yellow;
            bx.style.left = (r[0] * 100) + '%'; bx.style.top = (r[1] * 100) + '%';
            bx.style.width = ((r[2] - r[0]) * 100) + '%'; bx.style.height = ((r[3] - r[1]) * 100) + '%';
            hlFrag.appendChild(bx);
          }}
          tl.appendChild(tlFrag); hl.appendChild(hlFrag); ll.appendChild(llFrag);
          stage.appendChild(img); stage.appendChild(hl); stage.appendChild(tl); stage.appendChild(ll);
          slot.innerHTML = '';
          slot.appendChild(stage);
        }};

        window.moonScrollToPdfPage = function(idx) {{
          var slot = document.getElementById('ps-' + idx);
          if (!slot) return;
          curVisibleIdx = idx;
          slot.scrollIntoView({{ behavior: 'auto', block: 'start' }});
          syncVisibleSlots();
        }};

        window.moonTurnPage = function(delta) {{
          window.scrollBy(0, delta * Math.round(window.innerHeight * 0.88));
        }};

        window.addEventListener('scroll', function() {{
          if (scrollTimer) clearTimeout(scrollTimer);
          scrollTimer = setTimeout(syncVisibleSlots, 70);
        }}, {{ passive: true }});

        document.addEventListener('wheel', function(e) {{
          if (e.ctrlKey) {{
            e.preventDefault();
            sendMsg({{ cmd: 'zoom_delta', delta: e.deltaY < 0 ? 1 : -1 }});
          }}
        }}, {{ passive: false }});

        document.addEventListener('mouseup', function(e) {{
          var sel = window.getSelection();
          var txt = sel ? sel.toString().trim() : '';
          if (txt.length > 0) {{
            var rng = sel.getRangeAt(0);
            var stEl = rng.startContainer.parentElement && rng.startContainer.parentElement.closest('.pdf-stage');
            var rectArr = null;
            if (stEl) {{
              var stR = stEl.getBoundingClientRect();
              var r = rng.getBoundingClientRect();
              rectArr = [(r.left-stR.left)/stR.width, (r.top-stR.top)/stR.height, (r.right-stR.left)/stR.width, (r.bottom-stR.top)/stR.height];
            }}
            sendMsg({{ cmd: 'selection', text: txt, start: 0, end: txt.length, pdf_rect: rectArr }});
          }} else {{
            var ratio = e.clientX / Math.max(1, window.innerWidth);
            if (ratio >= 0.3 && ratio <= 0.7) sendMsg({{ cmd: 'tap_center' }});
          }}
        }});

        window.addEventListener('load', function() {{
          var target = document.getElementById('ps-' + INIT_IDX);
          if (target) target.scrollIntoView({{ behavior: 'auto', block: 'start' }});
          setTimeout(syncVisibleSlots, 40);
        }});
        </script></body></html>",
        bg = bg_hex, fg = fg_hex, w = width_px, h = est_h, inv = dark_invert,
        slots = slots_html, total = total_pages, search = search_json, init_idx = initial_page_idx
    );

    let _ = fs::write(&out_path, html);
    out_path
}

fn render_rich_html_doc(
    raw_html: &str,
    base_dir: Option<&Path>,
    chapter_idx: usize,
    settings: &ReaderSettings,
    rules: &[ReplaceRule],
    highlights: &[Highlight],
    footnotes: &HashMap<String, String>,
    search_term: &str,
    initial_char_offset: usize,
    initial_dom_anchor: &str,
    initial_fragment: &str,
    bg_hex: &str,
    fg_hex: &str,
    custom_font_css: &str,
    chosen_font: &str,
) -> String {
    let (head_extra, body_raw) = split_head_and_body(raw_html);
    let body_clean = apply_text_rules_html(&body_raw, rules);
    let base_tag = base_dir.map(|d| format!("<base href='{}/' />", path_to_file_url(d))).unwrap_or_default();

    let chap_hls: Vec<&Highlight> = highlights.iter().filter(|h| h.chapter == chapter_idx).collect();
    let hls_json = serde_json::to_string(&chap_hls).unwrap_or_else(|_| "[]".to_string());
    let fn_json = serde_json::to_string(footnotes).unwrap_or_else(|_| "{}".to_string());
    let search_json = serde_json::to_string(search_term).unwrap_or_else(|_| "\\"\\"".to_string());
    let anchor_json = serde_json::to_string(initial_dom_anchor).unwrap_or_else(|_| "\\"\\"".to_string());
    let frag_json = serde_json::to_string(initial_fragment).unwrap_or_else(|_| "\\"\\"".to_string());

    let line_height = 1.35 + (settings.line_spacing as f32 * 0.04);
    let indent_em = if settings.first_line_indent { 1.6 } else { 0.0 };
    let font_rule = if settings.use_publisher_fonts && settings.custom_font_path.trim().is_empty() {
        String::new()
    } else {
        format!("font-family: {} !important;", chosen_font)
    };
    let drop_cap_css = if settings.drop_caps {
        "#moon-article p:first-of-type::first-letter { float:left; font-size:3.1em; line-height:0.85; padding-right:7px; font-weight:700; }"
    } else { "" };

    let paginated_css = if settings.paginated {
        let gap = settings.margin_px * 2;
        let col_w = if settings.dual_page {
            format!("calc((100vw - {}px) / 2)", settings.margin_px * 4)
        } else {
            format!("calc(100vw - {}px)", settings.margin_px * 2)
        };
        format!(
            "html, body {{ height: 100vh; overflow: hidden; margin: 0; padding: 0; }}
             #moon-viewport {{ position:relative; z-index:2; height: 100vh; width: 100vw; overflow-x: auto; overflow-y: hidden; scrollbar-width: none; padding: 26px {m}px 32px {m}px; box-sizing: border-box; }}
             #moon-viewport::-webkit-scrollbar {{ display: none; }}
             #moon-article {{ height: calc(100vh - 60px); column-width: {col_w}; column-gap: {gap}px; column-fill: auto; }}",
            m = settings.margin_px, col_w = col_w, gap = gap
        )
    } else {
        format!(
            "body {{ margin: 0; padding: 0; }}
             #moon-viewport {{ position:relative; z-index:2; max-width: 980px; margin: 0 auto; padding: 28px {m}px 64px {m}px; box-sizing: border-box; }}",
            m = settings.margin_px
        )
    };

    let texture_css = resolve_texture_css(settings);
    let spine_css = if settings.dual_page && settings.paginated { "display: block;" } else { "display: none;" };
    let ruler_css = if settings.reading_ruler { "display: block;" } else { "display: none;" };
    let anim_ms = match settings.page_anim.as_str() { "Instant" => 0, "Fade" => 180, _ => 220 };

    format!(
        "<!DOCTYPE html><html><head><meta charset='utf-8'>{base}{head_extra}
        <style>
        {custom_font_css}
        body {{
          background-color: {bg} !important;
          color: {fg} !important;
          font-size: {fsize}px !important;
          line-height: {lh:.2} !important;
          text-align: {just};
          transition: opacity {anim_ms}ms ease;
        }}
        #moon-bg-layer {{ position:fixed; inset:0; pointer-events:none; z-index:0; {texture_css} }}
        #moon-article {{ color: {fg}; }}
        #moon-article p, #moon-article div, #moon-article li, #moon-article td, #moon-article th, #moon-article h1, #moon-article h2, #moon-article h3, #moon-article h4, #moon-article blockquote {{
          color: {fg}; {font_rule}
        }}
        #moon-article p {{ text-indent: {indent:.2}em; margin-bottom: {pspace}px; margin-top: 0; }}
        #moon-article img, #moon-article svg {{ max-width: 100%; height: auto; break-inside: avoid; }}
        #moon-article table {{ border-collapse: collapse; max-width: 100%; margin: 12px 0; break-inside: avoid; }}
        #moon-article td, #moon-article th {{ border: 1px solid rgba(128,128,128,0.35); padding: 6px 10px; }}
        #moon-article a {{ color: #2563eb; text-decoration: underline; }}
        {drop_cap_css}
        {paginated_css}
        #moon-spine {{
          {spine_css} position: fixed; top: 0; bottom: 0; left: calc(50% - 14px); width: 28px; pointer-events: none; z-index: 40;
          background: linear-gradient(to right, rgba(0,0,0,0), rgba(0,0,0,0.14), rgba(0,0,0,0));
        }}
        #moon-ruler {{
          {ruler_css} position: fixed; left: 0; right: 0; top: 42%; height: 34px; pointer-events: none; z-index: 35;
          background: rgba(250, 204, 21, 0.14); border-top: 1px solid rgba(234,179,8,0.3); border-bottom: 1px solid rgba(234,179,8,0.3);
        }}
        #moon-fn-popup {{
          display: none; position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%);
          max-width: min(560px, 90vw); max-height: 45vh; overflow-y: auto; z-index: 99;
          background: #1e293b; color: #f8fafc; padding: 14px 18px; border-radius: 10px;
          box-shadow: 0 12px 32px rgba(0,0,0,0.45); font-family: sans-serif; font-size: 14px; line-height: 1.5;
        }}
        #moon-fn-close {{ float:right; background:#334155; color:#fff; border:none; border-radius:4px; padding:2px 8px; cursor:pointer; margin-left:10px; }}
        .hl-highlight.hl-yellow {{ background: #fde047; color: #0f172a; }}
        .hl-highlight.hl-green {{ background: #86efac; color: #0f172a; }}
        .hl-highlight.hl-blue {{ background: #93c5fd; color: #0f172a; }}
        .hl-highlight.hl-pink {{ background: #f9a8d4; color: #0f172a; }}
        .hl-highlight.hl-purple {{ background: #d8b4fe; color: #0f172a; }}
        .hl-underline.hl-yellow {{ border-bottom: 2.5px solid #eab308; }}
        .hl-underline.hl-green {{ border-bottom: 2.5px solid #16a34a; }}
        .hl-underline.hl-blue {{ border-bottom: 2.5px solid #2563eb; }}
        .hl-underline.hl-pink {{ border-bottom: 2.5px solid #db2777; }}
        .hl-underline.hl-purple {{ border-bottom: 2.5px solid #9333ea; }}
        .hl-wavy.hl-yellow {{ text-decoration: underline wavy #eab308 2px; }}
        .hl-wavy.hl-green {{ text-decoration: underline wavy #16a34a 2px; }}
        .hl-wavy.hl-blue {{ text-decoration: underline wavy #2563eb 2px; }}
        .hl-wavy.hl-pink {{ text-decoration: underline wavy #db2777 2px; }}
        .hl-wavy.hl-purple {{ text-decoration: underline wavy #9333ea 2px; }}
        .hl-strike.hl-yellow, .hl-strike.hl-green, .hl-strike.hl-blue, .hl-strike.hl-pink, .hl-strike.hl-purple {{ text-decoration: line-through 2px #ef4444; }}
        .moon-search-hit {{ background: #fb923c; color: #000; border-radius: 2px; }}
        .moon-tts-active {{ background: rgba(56, 189, 248, 0.32); border-radius: 3px; }}
        </style></head>
        <body>
          <div id='moon-bg-layer'></div>
          <div id='moon-spine'></div>
          <div id='moon-ruler'></div>
          <div id='moon-viewport'><article id='moon-article'>{body_clean}</article></div>
          <div id='moon-fn-popup'><button id='moon-fn-close'>Close</button><div id='moon-fn-body'></div></div>
          <script>
          var PAGINATED = {paginated_bool};
          var ANIM_MODE = {anim_mode_json};
          var SAVED_HLS = {hls_json};
          var FOOTNOTES = {fn_json};
          var SEARCH_Q = {search_json};
          var INIT_OFFSET = {initial_char_offset};
          var INIT_ANCHOR = {anchor_json};
          var INIT_FRAG = {frag_json};

          function sendMsg(obj) {{ document.title = 'MOON:' + JSON.stringify(obj); }}

          function getCharRangeOfSelection(sel) {{
            var root = document.getElementById('moon-article');
            if (!sel || !sel.rangeCount) return [0, 0];
            var range = sel.getRangeAt(0);
            var pre = range.cloneRange();
            pre.selectNodeContents(root);
            pre.setEnd(range.startContainer, range.startOffset);
            var start = pre.toString().length;
            return [start, start + range.toString().length];
          }}

          // Multi-node safe text-range wrapper (#14) — never drops overlapping styles
          function applyRangeTag(start, end, cls) {{
            if (end <= start) return;
            var root = document.getElementById('moon-article');
            var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
            var idx = 0, node, targets = [];
            while ((node = walker.nextNode())) {{
              var len = node.nodeValue.length;
              if (idx + len > start && idx < end) {{
                targets.push([node, Math.max(0, start - idx), Math.min(len, end - idx)]);
              }}
              idx += len;
            }}
            for (var i = targets.length - 1; i >= 0; i--) {{
              var t = targets[i], tn = t[0], sOff = t[1], eOff = t[2];
              if (sOff >= eOff || !tn.parentNode) continue;
              var mid = (sOff > 0) ? tn.splitText(sOff) : tn;
              if (eOff - sOff < mid.nodeValue.length) mid.splitText(eOff - sOff);
              var sp = document.createElement('span');
              sp.className = cls;
              mid.parentNode.replaceChild(sp, mid);
              sp.appendChild(mid);
            }}
          }}

          // Exact DOM Position Anchor (#16)
          function domPathForNode(node) {{
            var root = document.getElementById('moon-article');
            var path = [];
            var cur = node;
            while (cur && cur !== root && cur.parentNode) {{
              var ch = cur.parentNode.childNodes;
              for (var i = 0; i < ch.length; i++) {{
                if (ch[i] === cur) {{ path.unshift(i); break; }}
              }}
              cur = cur.parentNode;
            }}
            return path.join('/');
          }}

          function nodeFromDomPath(pathStr) {{
            if (!pathStr) return null;
            var parts = pathStr.split(':');
            var indices = parts[0].split('/');
            var cur = document.getElementById('moon-article');
            for (var i = 0; i < indices.length; i++) {{
              var n = parseInt(indices[i], 10);
              if (isNaN(n) || !cur || !cur.childNodes[n]) return null;
              cur = cur.childNodes[n];
            }}
            return {{ node: cur, offset: parseInt(parts[1] || '0', 10) || 0 }};
          }}

          function computeVisibleAnchor() {{
            var root = document.getElementById('moon-article');
            var walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, null);
            var el;
            while ((el = walker.nextNode())) {{
              var r = el.getBoundingClientRect();
              if (r.width > 0 && r.height > 0 && r.left >= 0 && r.left < window.innerWidth && r.top >= 0) {{
                return domPathForNode(el) + ':0';
              }}
            }}
            return '';
          }}

          function scrollToElementClean(el) {{
            if (!el) return false;
            var vp = document.getElementById('moon-viewport');
            if (PAGINATED) {{
              var r = el.getBoundingClientRect();
              var absX = vp.scrollLeft + r.left - vp.getBoundingClientRect().left;
              var colPage = Math.max(0, Math.floor(absX / Math.max(1, vp.clientWidth)));
              vp.scrollLeft = colPage * vp.clientWidth;
            }} else {{
              el.scrollIntoView({{ behavior: 'auto', block: 'start' }});
            }}
            return true;
          }}

          function reportMetrics() {{
            var vp = document.getElementById('moon-viewport');
            var art = document.getElementById('moon-article');
            var totalLen = (art.textContent || '').length;
            var anchor = computeVisibleAnchor();
            if (PAGINATED) {{
              var w = Math.max(1, vp.clientWidth);
              var total = Math.max(1, Math.round(vp.scrollWidth / w));
              var page = Math.min(total, Math.floor(vp.scrollLeft / w) + 1);
              var off = Math.round((vp.scrollLeft / Math.max(1, vp.scrollWidth)) * totalLen);
              sendMsg({{ cmd: 'metrics', page: page, total: total, offset: off, anchor: anchor }});
            }} else {{
              var h = Math.max(1, window.innerHeight);
              var totalH = Math.max(h, document.documentElement.scrollHeight);
              var total2 = Math.max(1, Math.ceil(totalH / h));
              var page2 = Math.min(total2, Math.floor(window.scrollY / h) + 1);
              var off2 = Math.round((window.scrollY / totalH) * totalLen);
              sendMsg({{ cmd: 'metrics', page: page2, total: total2, offset: off2, anchor: anchor }});
            }}
          }}

          function unwrapClass(cls) {{
            var prev = document.querySelectorAll('.' + cls);
            for (var i = 0; i < prev.length; i++) {{
              var p = prev[i];
              var txt = document.createTextNode(p.textContent);
              p.parentNode.replaceChild(txt, p);
            }}
            var art = document.getElementById('moon-article');
            if (art && art.normalize) art.normalize();
          }}

          var lastSearchCursor = -1;
          window.moonClearSearch = function() {{
            lastSearchCursor = -1;
            unwrapClass('moon-search-hit');
          }};

          window.moonFindNext = function(term) {{
            unwrapClass('moon-search-hit');
            var art = document.getElementById('moon-article');
            if (!art || !term) {{ sendMsg({{ cmd: 'find_next_chap' }}); return; }}
            var full = (art.textContent || '').toLowerCase();
            var q = term.toLowerCase();
            var idx = full.indexOf(q, lastSearchCursor + 1);
            if (idx === -1) {{
              lastSearchCursor = -1;
              sendMsg({{ cmd: 'find_next_chap' }});
              return;
            }}
            lastSearchCursor = idx;
            applyRangeTag(idx, idx + q.length, 'moon-search-hit');
            var hit = document.querySelector('.moon-search-hit');
            if (hit) scrollToElementClean(hit);
            reportMetrics();
          }};

          // Interactive TTS live sentence highlight (#15)
          window.moonFocusSentence = function(sentenceTxt, startHint) {{
            unwrapClass('moon-tts-active');
            var art = document.getElementById('moon-article');
            if (!sentenceTxt || !art) return;
            var full = art.textContent || '';
            var probe = sentenceTxt.trim().slice(0, 48);
            var hint = (typeof startHint === 'number' && startHint > 0) ? Math.max(0, startHint - 80) : 0;
            var idx = full.indexOf(probe, hint);
            if (idx === -1) idx = full.indexOf(probe);
            if (idx !== -1) {{
              applyRangeTag(idx, idx + sentenceTxt.trim().length, 'moon-tts-active');
              var hit = document.querySelector('.moon-tts-active');
              scrollToElementClean(hit);
              reportMetrics();
            }}
          }};

          window.moonTurnPage = function(delta) {{
            var vp = document.getElementById('moon-viewport');
            if (ANIM_MODE === 'Fade') {{
              document.body.style.opacity = '0.35';
              setTimeout(function() {{ document.body.style.opacity = '1'; }}, 90);
            }}
            if (PAGINATED) {{
              var w = vp.clientWidth, cur = vp.scrollLeft;
              if (delta > 0) {{
                if (cur + w >= vp.scrollWidth - 8) {{ sendMsg({{ cmd: 'next_chapter' }}); return; }}
                vp.scrollBy({{ left: w, behavior: ANIM_MODE === 'Slide' ? 'smooth' : 'auto' }});
              }} else {{
                if (cur <= 8) {{ sendMsg({{ cmd: 'prev_chapter' }}); return; }}
                vp.scrollBy({{ left: -w, behavior: ANIM_MODE === 'Slide' ? 'smooth' : 'auto' }});
              }}
            }} else {{
              var step = window.innerHeight * 0.9;
              if (delta > 0 && (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 8)) {{ sendMsg({{ cmd: 'next_chapter' }}); return; }}
              if (delta < 0 && window.scrollY <= 8) {{ sendMsg({{ cmd: 'prev_chapter' }}); return; }}
              window.scrollBy(0, delta * step);
            }}
            setTimeout(reportMetrics, 240);
          }};

          window.moonScrollStep = function(px) {{
            var vp = document.getElementById('moon-viewport');
            if (PAGINATED) vp.scrollLeft += px * 12; else window.scrollBy(0, px);
            reportMetrics();
          }};

          document.getElementById('moon-fn-close').addEventListener('click', function() {{
            document.getElementById('moon-fn-popup').style.display = 'none';
          }});

          document.addEventListener('click', function(e) {{
            var a = e.target.closest ? e.target.closest('a') : null;
            if (a) {{
              var href = a.getAttribute('href') || '';
              if (href.indexOf('#') !== -1 || a.getAttribute('epub:type') === 'noteref' || a.getAttribute('role') === 'doc-noteref') {{
                e.preventDefault();
                var hash = href.indexOf('#') !== -1 ? '#' + href.split('#')[1] : '';
                var localEl = hash ? document.getElementById(hash.slice(1)) : null;
                var text = localEl ? localEl.textContent : (FOOTNOTES[href] || FOOTNOTES[hash] || '');
                if (text) {{
                  document.getElementById('moon-fn-body').textContent = text;
                  document.getElementById('moon-fn-popup').style.display = 'block';
                  return;
                }}
              }}
              if (href && href.indexOf('http') !== 0) {{
                e.preventDefault();
                sendMsg({{ cmd: 'goto_href', href: href }});
                return;
              }}
            }}
          }});

          document.addEventListener('mousemove', function(e) {{
            var ruler = document.getElementById('moon-ruler');
            if (ruler && ruler.style.display !== 'none') ruler.style.top = Math.max(0, e.clientY - 17) + 'px';
          }});

          document.addEventListener('mouseup', function(e) {{
            if (e.target.closest && (e.target.closest('a') || e.target.closest('#moon-fn-popup'))) return;
            var sel = window.getSelection();
            var txt = sel ? sel.toString().trim() : '';
            if (txt.length > 0) {{
              var pair = getCharRangeOfSelection(sel);
              sendMsg({{ cmd: 'selection', text: txt, start: pair[0], end: pair[1] }});
            }} else {{
              var ratio = e.clientX / Math.max(1, window.innerWidth);
              if (ratio < 0.25) window.moonTurnPage(-1);
              else if (ratio > 0.75) window.moonTurnPage(1);
              else sendMsg({{ cmd: 'tap_center' }});
            }}
          }});

          var wheelLock = 0;
          document.addEventListener('wheel', function(e) {{
            if (!PAGINATED) return;
            var now = Date.now();
            if (now - wheelLock < 180) return;
            if (Math.abs(e.deltaY) > 12 || Math.abs(e.deltaX) > 12) {{
              e.preventDefault();
              wheelLock = now;
              var d = (e.deltaY !== 0 ? e.deltaY : e.deltaX) > 0 ? 1 : -1;
              window.moonTurnPage(d);
            }}
          }}, {{ passive: false }});

          window.addEventListener('load', function() {{
            for (var i = 0; i < SAVED_HLS.length; i++) {{
              var st = SAVED_HLS[i].style || 'highlight';
              applyRangeTag(SAVED_HLS[i].start_char, SAVED_HLS[i].end_char, 'hl-' + st + ' hl-' + SAVED_HLS[i].color);
            }}
            if (SEARCH_Q) {{
              var bodyTxt = (document.getElementById('moon-article').textContent || '').toLowerCase();
              var idx = bodyTxt.indexOf(SEARCH_Q.toLowerCase());
              if (idx !== -1) {{
                lastSearchCursor = idx;
                applyRangeTag(idx, idx + SEARCH_Q.length, 'moon-search-hit');
                var hitEl = document.querySelector('.moon-search-hit');
                if (hitEl) scrollToElementClean(hitEl);
              }}
            }}

            var restored = false;
            if (INIT_FRAG) {{
              var fragEl = document.getElementById(INIT_FRAG);
              if (fragEl) restored = scrollToElementClean(fragEl);
            }}
            if (!restored && INIT_ANCHOR) {{
              var resolved = nodeFromDomPath(INIT_ANCHOR);
              if (resolved && resolved.node) {{
                var targetEl = (resolved.node.nodeType === 1) ? resolved.node : resolved.node.parentElement;
                if (targetEl) restored = scrollToElementClean(targetEl);
              }}
            }}
            if (!restored && INIT_OFFSET > 0) {{
              var totalLen = Math.max(1, (document.getElementById('moon-article').textContent || '').length);
              var frac = Math.min(0.98, INIT_OFFSET / totalLen);
              var vp = document.getElementById('moon-viewport');
              if (PAGINATED) {{
                var targetPage = Math.floor((frac * vp.scrollWidth) / Math.max(1, vp.clientWidth));
                vp.scrollLeft = targetPage * vp.clientWidth;
              }} else {{
                window.scrollTo(0, frac * document.documentElement.scrollHeight);
              }}
            }}
            setTimeout(reportMetrics, 120);
          }});
          </script>
        </body></html>",
        base = base_tag, head_extra = head_extra, custom_font_css = custom_font_css,
        bg = bg_hex, fg = fg_hex, fsize = settings.font_size, lh = line_height,
        just = if settings.justify == "left" { "left" } else { "justify" },
        anim_ms = anim_ms, texture_css = texture_css, font_rule = font_rule,
        indent = indent_em, pspace = settings.paragraph_spacing,
        drop_cap_css = drop_cap_css, paginated_css = paginated_css,
        spine_css = spine_css, ruler_css = ruler_css, body_clean = body_clean,
        paginated_bool = if settings.paginated { "true" } else { "false" },
        anim_mode_json = json!(settings.page_anim), hls_json = hls_json,
        fn_json = fn_json, search_json = search_json, initial_char_offset = initial_char_offset,
        anchor_json = anchor_json, frag_json = frag_json
    )
}
`;
