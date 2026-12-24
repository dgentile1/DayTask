"""Test helper: Settings is a menu of buttons, each opening a popup (<dialog class="settings-dlg">).

The browser tests were written when Settings was one long form. settings_aware(page) wraps a
page's fill/click/check/... so that a target inside a closed Settings popup first opens that
popup (like pressing its button), '#settings-form button[type=submit]' presses Save in the
open popup, and clicking outside an open popup (a tab) presses Esc first, which is Cancel. Edits made in one popup stay in the form when the helper switches to another, the
same as a person editing several groups before saving would see after one Save.
"""

SUBMIT = '#settings-form button[type=submit]'

_OPEN_FOR = """(sel) => {
  let el = null;
  try { el = document.querySelector(sel); } catch { return false; }
  const dlg = el && el.closest('dialog.settings-dlg');
  if (!dlg) return false;
  if (dlg.open) { for (const d of dlg.querySelectorAll('details.set-sec')) d.open = true; return false; }
  for (const d of document.querySelectorAll('dialog.settings-dlg[open]')) d.close(); // keeps its edits in the form
  document.querySelector(`[data-act="settings-open"][data-group="${dlg.id.slice(5)}"]`).click();
  // Sections start folded; unfold them so their fields can be used.
  for (const d of dlg.querySelectorAll('details.set-sec')) d.open = true;
  return true;
}"""


def settings_aware(pg):
    def ensure_open(sel):
        if isinstance(sel, str) and sel != SUBMIT:
            try:
                pg.evaluate(_OPEN_FOR, sel)
            except Exception:
                pass

    def cancel_if_outside(sel):
        # Clicking outside an open popup (a tab, say): a person would close it first. Esc = Cancel.
        if not isinstance(sel, str) or sel == SUBMIT:
            return
        try:
            outside = pg.evaluate("""(sel) => {
              if (!document.querySelector('dialog.settings-dlg[open]')) return false;
              let el = null; try { el = document.querySelector(sel); } catch { return false; }
              return !!el && !el.closest('dialog.settings-dlg[open]');
            }""", sel)
        except Exception:
            outside = False
        if outside:
            pg.keyboard.press('Escape')
            pg.wait_for_timeout(150)

    def wrap(name):
        orig = getattr(pg, name)

        def inner(sel, *a, **k):
            if name == 'click' and sel == SUBMIT:
                if pg.locator('#settings-form dialog[open]').count():
                    return orig('#settings-form dialog[open] button[type=submit]', *a, **k)
                return pg.evaluate("document.getElementById('settings-form').requestSubmit()")
            if name == 'inner_text' and sel == '#settings-form':
                return pg.evaluate("document.getElementById('settings-form').textContent")
            if name == 'click':
                cancel_if_outside(sel)
            ensure_open(sel)
            return orig(sel, *a, **k)
        setattr(pg, name, inner)

    for n in ('fill', 'click', 'check', 'uncheck', 'press', 'select_option', 'input_value', 'is_checked', 'locator', 'inner_text', 'type'):
        wrap(n)
    return pg
