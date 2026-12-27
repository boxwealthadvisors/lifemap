"""Run python -B tests/authModal.py after npm run build (requires Playwright and Chrome)."""
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

DIST = Path(__file__).resolve().parents[1] / "dist"
ORIGIN = "http://127.0.0.1:5174"
GIS = """
window.google = {accounts: {id: {
  initialize(options) { this.cancel = () => options.callback({}) },
  renderButton(host) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = 'Test Google'
    button.onclick = this.cancel
    host.replaceChildren(button)
  }
}}}
"""


def exercise(browser, query):
    page = browser.new_page(viewport={"width": 1600, "height": 960})
    page.set_default_timeout(4000)
    logins = []
    errors = []
    page.on("pageerror", lambda error: errors.append(error))

    def intercept(route):
        url = route.request.url
        path = urlsplit(url).path
        if path == "/api/google/config":
            return route.fulfill(json={"enabled": True, "webClientId": "test"})
        if path == "/api/google/nonce":
            return route.fulfill(json={"nonce": "a" * 64})
        if path == "/api/login":
            logins.append(route.request.post_data_json)
            if not query:
                return route.fulfill(json={"role": "client", "user": {"id": 1, "name": "Demo"}})
            return route.fulfill(json={"requiresOtp": True, "pendingToken": "test"})
        if url == "https://accounts.google.com/gsi/client":
            return route.fulfill(body=GIS, content_type="application/javascript")
        if url.startswith(ORIGIN + "/"):
            file = (DIST / (path[1:] or "index.html")).resolve()
            if DIST in file.parents and file.is_file():
                return route.fulfill(path=file)
        route.abort()

    page.route("**/*", intercept)
    page.goto(ORIGIN + "/" + query)
    password = page.locator("#login-password")
    account = page.get_by_role("button", name="Account menu")
    signin = page.get_by_role("button", name="Sign in", exact=True)

    def reopen():
        account.click()
        signin.click()
        expect(password).to_be_visible()
        expect(password).to_have_value("")

    if not query:
        reopen()
    expect(password).to_be_visible()
    page.locator("#login-identifier").fill("test@example.invalid")
    for key in ("Delete", "Backspace"):
        password.fill("synthetic")
        password.press("Control+a")
        password.press(key)
        expect(password).to_have_value("")
        expect(password).to_be_visible()
    password.fill("synthetic")
    password.clear()
    expect(password).to_be_visible()
    assert not logins
    print("Password edits passed", query)
    password.fill("synthetic")
    box = password.bounding_box()
    page.mouse.move(box["x"] + 30, box["y"] + 10)
    page.mouse.down()
    page.mouse.move(5, 5, steps=6)
    page.mouse.up()
    expect(password).to_be_visible()
    assert page.url.endswith("?signin=1")
    page.locator('.lm-modal [aria-label="Close"]').click()
    reopen()
    page.mouse.click(5, 5)
    reopen()
    password.press("Escape")
    expect(password).to_be_visible()

    google = page.get_by_text("Test Google", exact=True)
    google.click()
    expect(page.get_by_text("Google sign-in was cancelled")).to_be_visible()
    page.get_by_role("button", name="Sign up", exact=True).click()
    expect(page.get_by_text("Accept the Privacy Notice to continue with Google.")).to_be_visible()
    expect(google).to_have_count(0)
    page.locator("#signup-consent").check()
    google.click()
    expect(page.get_by_text("Google sign-in was cancelled")).to_be_visible()
    signin.click()
    page.locator("#login-identifier").fill("test@example.invalid")
    password.fill("synthetic")
    signin.click()
    if query:
        expect(page.locator("#login-otp")).to_be_visible()
    else:
        expect(password).to_be_hidden()
        expect(page.locator(".nm")).to_have_text("Demo")
    assert logins == [{"identifier": "test@example.invalid", "password": "synthetic"}]
    assert not errors, errors
    page.close()
    print("Dialog, Google and password login passed", query)


if __name__ == "__main__":
    with sync_playwright() as playwright:
        chrome = playwright.chromium.launch(channel="chrome")
        for start in ("?signin=1", ""):
            exercise(chrome, start)
        chrome.close()
