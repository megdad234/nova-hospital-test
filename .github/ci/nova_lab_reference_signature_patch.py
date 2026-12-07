"""Two lab-only changes: multiline reference text and a handwritten signature row.

Run AFTER the existing NOVA lab/print patches. No schema/data migrations, no
clinical defaults, no receipt or shared stylesheet changes. Fail on any
unexpected anchor instead of modifying a different renderer.
"""
from pathlib import Path
import ast

LIMIT = 1000
MARKER = 'NOVA_LAB_REFERENCE_SIGNATURE_20261207'

def once(text, before, after, label):
    if text.count(before) != 1:
        raise RuntimeError('Unexpected NOVA lab anchor: ' + label)
    return text.replace(before, after, 1)

def patch_app(source):
    if MARKER in source:
        raise RuntimeError('Lab patch already applied')
    source = once(source,
        '<input name="reference_range" maxlength="150">',
        '<textarea name="reference_range" maxlength="1000" rows="3"></textarea>',
        'new test reference')
    for key in ('reference_all', 'reference_male', 'reference_female'):
        source = once(source,
            '<input data-key="'+key+'" value="${esc(p.'+key+')}">',
            '<textarea data-key="'+key+'" maxlength="1000" rows="3">${esc(p.'+key+')}</textarea>',
            'edit '+key)
    source = once(source,
        "row.querySelectorAll('input[data-key]')",
        "row.querySelectorAll('input[data-key],textarea[data-key]')",
        'profile form serialization')
    # The paired-urine renderer contains a normal single-row path and the
    # original pair path; both retain their existing field IDs and logic.
    source = once(source,
        """'<td dir="ltr" class="reference">'+(esc(x.reference_range)||'—')""",
        """'<td dir="ltr" class="reference" style="white-space:pre-line!important">'+(esc(x.reference_range)||'—')""",
        'editable reference')
    source = once(source,
        """'<td dir="ltr" class="reference">'+meta(x,other,'reference_range')""",
        """'<td dir="ltr" class="reference" style="white-space:pre-line!important">'+meta(x,other,'reference_range')""",
        'paired reference')
    source = once(source,
        '<td dir="ltr">${esc(x.reference_range)}</td>',
        '<td dir="ltr" style="white-space:pre-line!important">${esc(x.reference_range)}</td>',
        'read-only reference')
    # Restrict the changes to the actual lab printReport function.
    start = source.index('async function printReport(id)')
    end = source.index('novaLabPrintA4Portrait(html);', start)
    report = source[start:end]
    report = once(report,
        '<td dir="ltr">${esc(x.reference_range)||\'—\'}</td>',
        '<td dir="ltr" style="white-space:pre-line!important">${esc(x.reference_range)||\'—\'}</td>',
        'printed reference')
    footer = '<footer class="print-foot"><span>'
    signature = (
        '<div data-nova-lab-signature="1" dir="ltr" '
        'style="display:flex;justify-content:space-between;gap:12px;'
        'margin-top:6px;break-inside:avoid-page;break-after:avoid-page">'
        '<span style="flex:1">Confirmed By: '
        '<span style="display:inline-block;width:55%;border-bottom:1px solid currentColor">&nbsp;</span></span>'
        '<span style="flex:1">Signature: '
        '<span style="display:inline-block;width:55%;border-bottom:1px solid currentColor">&nbsp;</span></span>'
        '</div>')
    report = once(report, footer, signature+footer, 'lab report footer')
    source = source[:start]+report+source[end:]
    return source+'\n/* '+MARKER+' */\n'

def patch_core(source):
    # safe_text already preserves internal newlines. Expand only the range limit.
    return once(source, "ref=safe_text(data,'reference_range',150)",
                "ref=safe_text(data,'reference_range',1000)", 'new test API')

def patch_lab(source):
    return once(source,
        "vals=[txt(row,k,100) for k in ('reference_all','reference_male','reference_female')]",
        "vals=[txt(row,k,1000) for k in ('reference_all','reference_male','reference_female')]",
        'edit reference API')

def apply(root):
    root=Path(root)
    paths = {
        root/'hospital/static/app.js': patch_app,
        root/'hospital/core.py': patch_core,
        root/'hospital/lab.py': patch_lab,
    }
    changed={}
    for path, patch in paths.items():
        original=path.read_text(encoding='utf-8')
        revised=patch(original)
        if path.suffix=='.py':
            ast.parse(revised, filename=str(path))
        changed[path]=revised
    # All three sources must pass exact anchors and Python syntax before writing.
    for path, revised in changed.items():
        path.write_text(revised, encoding='utf-8')
    print('NOVA_LAB_REFERENCE_SIGNATURE_APPLIED: app.js, core.py, lab.py only')

if __name__=='__main__':
    apply(Path(__file__).resolve().parents[2])
