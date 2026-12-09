import re, sys
def split(src):
    css = re.search(r'<style>(.*?)</style>', src, re.S).group(1)
    body = re.search(r'<body>(.*)</body>', src, re.S).group(1)
    js = re.search(r'<script>(.*?)</script>', body, re.S)
    markup = body.replace(js.group(0), '') if js else body
    return css, markup.strip(), (js.group(1) if js else '')
def scope_css(css, tab, ids, pre):
    css = re.sub(r'/\*.*?\*/', '', css, flags=re.S); out = []; i = 0; n = len(css)
    while i < n:
        j = css.find('{', i)
        if j < 0: break
        sel = css[i:j].strip(); depth = 1; k = j + 1
        while k < n and depth:
            depth += (css[k] == '{') - (css[k] == '}'); k += 1
        body = css[j+1:k-1]; i = k
        if sel.startswith('@'): out.append(sel + '{' + body + '}'); continue
        parts = [p.strip() for p in sel.split(',')]; keep = []
        for p in parts:
            if p.startswith(':root') or p in ('html', 'body', 'html,body'): continue
            keep.append('#tab-%s %s' % (tab, p))
        if keep: out.append(','.join(keep) + '{' + body + '}')
    res = '\n'.join(out)
    for x in sorted(ids, key=len, reverse=True): res = re.sub(r'#(?<!tab-)%s(?![\w-])' % re.escape(x), '#%s-%s' % (pre, x), res)
    return res
def prefix_ids(markup, pre):
    ids = set(re.findall(r'\bid="([^"]+)"', markup))
    return re.sub(r'\bid="([^"]+)"', lambda m: 'id="%s-%s"' % (pre, m.group(1)), markup), ids
DOLLAR = "const $ = id => document.getElementById(id);"
def module(tab, js, hide):
    assert DOLLAR in js, tab
    js = js.replace(DOLLAR, "const $ = id => document.getElementById('%s-' + id);" % tab)
    kd = "document.addEventListener('keydown', ev => {"
    if tab != 'mx':
        assert js.count(kd) == 1, (tab, js.count(kd)); js = js.replace(kd, kd + " if (STUDIO.cur !== '%s') return;" % tab)
    return "STUDIO.tabs.%s = (function(){\n%s\n%s\n})();\n" % (tab, js, hide)
def main():
    base = '/home/claude/'
    wb_css, wb_html, wb_js = split(open(base + 'wav-browser/wav-browser.html', encoding='utf-8').read())
    rc_css, rc_html, rc_js = split(open(base + 'navi-recorder/navi-recorder.html', encoding='utf-8').read())
    mx_css = open('mixer.css', encoding='utf-8').read(); mx_html = open('mixer.html', encoding='utf-8').read(); mx_js = open('mixer.js', encoding='utf-8').read()
    # Browser: D key tags Album = Deku Tree (for the Mixer's reference lines)
    nkey = "    case 'r': case 'R': ev.preventDefault(); if (P.data) playFrom(0); break;"
    assert wb_js.count(nkey) == 1
    wb_js = wb_js.replace(nkey, "    case 'd': case 'D': { ev.preventDefault(); const e = S.view[S.sel]; if (e) setTag(e, 'artist', e.info.artist === 'Great Deku Tree' ? '' : 'Great Deku Tree'); break; }\n" + nkey)
    wb_html = wb_html.replace('<kbd>N</kbd> Artist=Navi', '<kbd>N</kbd> Artist=Navi · <kbd>D</kbd> Artist=Great Deku Tree')
    parts = {}
    for tab, css, html in (('wb', wb_css, wb_html), ('rc', rc_css, rc_html), ('mx', mx_css, mx_html)):
        h, ids = prefix_ids(html, tab)
        parts[tab] = (scope_css(css, tab, ids, tab) if tab != 'mx' else scope_css(css, tab, ids, tab), h)
    # the mixer css was written with .mxapp-scoped selectors that start with '.mxapp #x'; ids need the same rename, handled above
    hide_wb = "return { show(){}, hide(){ try { stopSource(); } catch (e) {} }, busy(){ return false; } };"
    hide_rc = "return { show(){}, hide(){ try { stopPlay(); } catch (e) {} }, busy(){ return REC.on; } };"
    js = module('wb', wb_js, hide_wb) + module('rc', rc_js, hide_rc) + module('mx', mx_js, '')
    shell_css = '''
  :root{--bg:#15171b;--panel:#1b1e24;--panel2:#20242b;--line:#2b3039;--text:#d9dde3;--dim:#8b93a1;--accent:#4cc2ff;--accent2:#2a7fb0;--sel:#24425a;--selDim:#2a3340;--warn:#ffb454;--bad:#ff6b6b;--ok:#6bdc8c;--rec:#ff4d4d;--mine:#ffb454}
  *{box-sizing:border-box}
  html,body{height:100%;margin:0;background:var(--bg);color:var(--text);font:13px/1.35 "Segoe UI",system-ui,sans-serif}
  #shell{display:flex;flex-direction:column;height:100%}
  #tabs{display:flex;gap:2px;background:#0f1114;border-bottom:1px solid var(--line);padding:6px 10px 0}
  #tabs button{background:#171a1f;border:1px solid var(--line);border-bottom:0;border-radius:7px 7px 0 0;padding:7px 18px;color:var(--dim);font-weight:600}
  #tabs button.on{background:var(--bg);color:var(--text);border-color:#3a4150;box-shadow:0 2px 0 var(--bg)}
  #tabs .t{margin-left:auto;color:var(--dim);align-self:center;font-size:11.5px;padding-right:6px}
  #panes{flex:1;min-height:0;position:relative}
  .pane{position:absolute;inset:0;display:none} .pane.on{display:block}
  button,select{background:var(--panel2);color:var(--text);border:1px solid var(--line);border-radius:5px;padding:5px 10px;font:inherit;cursor:pointer}
  select{padding:5px 6px} button:hover{border-color:var(--accent2)} button.primary{background:var(--accent2);border-color:var(--accent2);color:#fff} button:disabled{opacity:.45;cursor:default}
  input[type=text],input:not([type]){background:#101216;color:var(--text);border:1px solid var(--line);border-radius:5px;padding:5px 8px;font:inherit}
  header{display:flex;gap:8px;align-items:center;padding:8px 10px;background:var(--panel);border-bottom:1px solid var(--line);flex-wrap:wrap}
  kbd{background:#101216;border:1px solid var(--line);border-radius:3px;padding:0 4px;font:11px ui-monospace,Consolas,monospace;color:var(--text)}
'''
    out = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>Navi Studio</title><meta name="viewport" content="width=device-width, initial-scale=1">\n<style>' + shell_css
    for tab in ('wb', 'rc', 'mx'): out += '\n/* ' + tab + ' */\n' + parts[tab][0]
    out += '''</style></head><body>
<div id="shell">
  <div id="tabs"><button data-t="wb" class="on">1 · Browser</button><button data-t="rc">2 · Recorder</button><button data-t="mx">3 · Mixer / A–B</button><span class="t">Navi Studio v3.1 · <kbd>Alt</kbd>+<kbd>1</kbd>/<kbd>2</kbd>/<kbd>3</kbd> switch tab</span></div>
  <div id="panes">
'''
    for tab in ('wb', 'rc', 'mx'): out += '<div class="pane%s" id="tab-%s">%s</div>\n' % (' on' if tab == 'wb' else '', tab, parts[tab][1])
    out += '''  </div>
</div>
<script>
const STUDIO = { cur: 'wb', tabs: {},
  show(id) {
    if (id === this.cur) return; const old = this.tabs[this.cur];
    if (old && old.busy && old.busy()) { alert('Stop the recording before switching tabs.'); return; }
    if (old && old.hide) old.hide(); this.cur = id;
    for (const b of document.querySelectorAll('#tabs button')) b.classList.toggle('on', b.dataset.t === id);
    for (const p of document.querySelectorAll('.pane')) p.classList.toggle('on', p.id === 'tab-' + id);
    const nu = this.tabs[id]; if (nu && nu.show) nu.show(); try { sessionStorage.setItem('navistudio.tab', id); } catch (e) {}
  } };
for (const b of document.querySelectorAll('#tabs button')) b.onclick = () => STUDIO.show(b.dataset.t);
document.addEventListener('keydown', ev => { if (ev.altKey && !ev.ctrlKey && '123'.includes(ev.key)) { ev.preventDefault(); STUDIO.show(['wb', 'rc', 'mx'][+ev.key - 1]); } });
</script>
<script>
''' + js + '''
</script></body></html>
'''
    open('/home/claude/studio/navi-studio.html', 'w', encoding='utf-8').write(out); print('built', len(out), 'bytes')
main()
