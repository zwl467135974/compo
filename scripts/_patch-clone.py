import io

# main.ts wiring
p = 'editor/src/main.ts'
s = io.open(p, encoding='utf-8').read()
if "from './clone.js'" not in s:
    s = s.replace("import { TextTool } from './text-tool.js';",
                  "import { TextTool } from './text-tool.js';\nimport { CloneTools } from './clone.js';")
if "let cloneTools: CloneTools;" not in s:
    s = s.replace("let textTool: TextTool;", "let textTool: TextTool;\nlet cloneTools: CloneTools;")
OLD = "  textTool = new TextTool(doc, viewport, () => paintState.fg, () => renderChrome());"
NEW = """  textTool = new TextTool(doc, viewport, () => paintState.fg, () => renderChrome());
  cloneTools = new CloneTools(doc, viewport, selection, paintState);"""
assert OLD in s
s = s.replace(OLD, NEW)

# pointer routing: clone/heal tools
OLD2 = """    if (e.button === 0 && paint.pointerDown(e)) {
      renderChrome();
      return;
    }"""
NEW2 = """    if ((paint.tool === 'clone' || paint.tool === 'heal') && e.button === 0) {
      const p = viewport.toDoc(e.offsetX, e.offsetY);
      cloneTools.tool = paint.tool === 'heal' ? 'heal' : 'clone';
      cloneTools.pointerDown(p.x, p.y, e.altKey, doc.activeLayerId);
      renderChrome();
      return;
    }
    if (e.button === 0 && paint.pointerDown(e)) {
      renderChrome();
      return;
    }"""
assert OLD2 in s
s = s.replace(OLD2, NEW2)

# move/up routing
OLD3 = """    const pixelTool = ['brush', 'eraser', 'marquee', 'ellipse-marquee', 'lasso', 'wand', 'gradient', 'shape-rect', 'shape-ellipse', 'shape-line'];
    if (pixelTool.includes(paint.tool)) {
      paint.pointerMove(e);
      // live redraw for stroke/preview updates
      if (e.buttons === 1 || paint.tool === 'brush' || paint.tool === 'eraser') viewport.draw();
      return;
    }"""
NEW3 = """    if (paint.tool === 'clone' || paint.tool === 'heal') {
      if (e.buttons === 1) {
        const p = viewport.toDoc(e.offsetX, e.offsetY);
        cloneTools.pointerMove(p.x, p.y, e.pressure > 0 ? e.pressure : 1);
        viewport.draw();
      }
      return;
    }
    const pixelTool = ['brush', 'eraser', 'marquee', 'ellipse-marquee', 'lasso', 'wand', 'gradient', 'shape-rect', 'shape-ellipse', 'shape-line'];
    if (pixelTool.includes(paint.tool)) {
      paint.pointerMove(e);
      if (e.buttons === 1 || paint.tool === 'brush' || paint.tool === 'eraser') viewport.draw();
      return;
    }"""
assert OLD3 in s
s = s.replace(OLD3, NEW3)

OLD4 = """  canvas.addEventListener('pointerup', (e) => {
    panLast = null;
    if (paint.tool !== 'move' && paint.tool !== 'transform') {"""
NEW4 = """  canvas.addEventListener('pointerup', (e) => {
    panLast = null;
    if (paint.tool === 'clone' || paint.tool === 'heal') {
      cloneTools.pointerUp();
      renderChrome();
      return;
    }
    if (paint.tool !== 'move' && paint.tool !== 'transform') {"""
assert OLD4 in s
s = s.replace(OLD4, NEW4)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('main ok')

# tools2d: add to union
p = 'editor/src/tools2d.ts'
s = io.open(p, encoding='utf-8').read()
s = s.replace("'shape-rect' | 'shape-roundrect' | 'shape-ellipse' | 'shape-line' | 'type';",
              "'shape-rect' | 'shape-roundrect' | 'shape-ellipse' | 'shape-line' | 'type' | 'clone' | 'heal';")
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('tools2d ok')

# shortcuts: S clone, J heal
p = 'editor/src/shortcuts.ts'
s = io.open(p, encoding='utf-8').read()
OLD5 = "        case 't': actions.setPixelTool('type'); return;"
NEW5 = OLD5 + """
        case 's': actions.setPixelTool('clone'); return;
        case 'j': actions.setPixelTool('heal'); return;"""
assert OLD5 in s
s = s.replace(OLD5, NEW5)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('shortcuts ok')

# keymap defaults
p = 'editor/src/keymap.ts'
s = io.open(p, encoding='utf-8').read()
s = s.replace("  { id: 'toolType', label: '工具：文字', key: 't' },",
              "  { id: 'toolType', label: '工具：文字', key: 't' },\n  { id: 'toolClone', label: '工具：仿制图章', key: 's' },\n  { id: 'toolHeal', label: '工具：修复画笔', key: 'j' },")
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('keymap ok')

# main dispatcher cases
p = 'editor/src/main.ts'
s = io.open(p, encoding='utf-8').read()
OLD6 = "        case 'toolType': return (actionsRef!.setPixelTool('type'), true);"
NEW6 = OLD6 + """
        case 'toolClone': return (actionsRef!.setPixelTool('clone'), true);
        case 'toolHeal': return (actionsRef!.setPixelTool('heal'), true);"""
assert OLD6 in s
s = s.replace(OLD6, NEW6)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('dispatcher ok')

# toolbar buttons
p = 'editor/index.html'
s = io.open(p, encoding='utf-8').read()
OLD7 = """        <button data-tool="type" class="tool" title="文字 (T)">Ｔ</button>"""
NEW7 = OLD7 + """
        <button data-tool="clone" class="tool" title="仿制图章 (S, Alt点击采样)">⎘</button>
        <button data-tool="heal" class="tool" title="修复画笔 (J)">✚</button>"""
assert OLD7 in s
s = s.replace(OLD7, NEW7)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('html ok')
