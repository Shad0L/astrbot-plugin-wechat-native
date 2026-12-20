import shutil
from pathlib import Path

from playwright.sync_api import sync_playwright


def test_preview_preserves_literal_input_across_renders():
    preview = Path(__file__).resolve().parents[1] / "docs" / "attachment-preview.html"
    marker = """'">&<b data-probe>text</b>"""
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=shutil.which("chromium"))
        page = browser.new_page(viewport={"width": 1440, "height": 950})
        page.set_default_timeout(3000)
        page.goto(preview.as_uri())
        page.click("#btn-new-dir")
        page.fill("#dm-name", marker)
        page.check('input[name="dm-vis"][value="selected"]')
        page.fill("#dt-manual", marker)
        page.click("#dt-manual-add")
        page.click("#dm-save")
        page.click("#btn-edit-dir")
        assert page.input_value("#dm-name") == marker
        assert marker in page.inner_text("#modal-title")
        assert page.locator("[data-dt]:checked").get_attribute("data-dt") == marker
        assert not page.locator("[data-probe]").count()

        page.reload()
        page.fill("#m-title", marker)
        summary = "\n</textarea>" + marker
        page.fill("#m-summary", summary)
        page.fill("#m-alias-input", marker)
        page.press("#m-alias-input", "Enter")
        page.click("#sw-status")
        page.get_by_role("button", name="移除别名 " + marker, exact=True).click()
        assert page.input_value("#m-title") == marker
        assert page.input_value("#m-summary") == summary
        assert not page.locator("[data-probe]").count()
        browser.close()
