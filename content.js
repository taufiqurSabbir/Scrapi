(() => {
  console.log("Content script loaded");
  // Notify popup that content script is ready
  chrome.runtime.sendMessage({ action: "contentScriptReady" });
  let stopFlag = false;

  async function autoScrollAndCollect() {
    let lastHeight = 0;
    let emails = new Set();
    let phones = new Set();
    let tries = 0;
    stopFlag = false;
    const phoneRegex = /\+?\d[\d\s().-]{7,}\d/g;
    while (tries < 10 && !stopFlag) {
      window.scrollTo(0, document.body.scrollHeight);
      await new Promise(r => setTimeout(r, 1200));
      const text = document.body.innerText;
      (text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-z]{2,}/g) || []).forEach(e => emails.add(e));
      (text.match(phoneRegex) || []).forEach(p => {
        // Clean and validate phone number
        const cleaned = p.replace(/[^\d+]/g, "");
        // Only add if at least 8 digits and starts with + or 0
        if ((cleaned.match(/\d/g) || []).length >= 8 && (/^\+|^0/.test(cleaned))) {
          phones.add(cleaned);
        }
      });
      if (document.body.scrollHeight === lastHeight) {
        tries++;
      } else {
        tries = 0;
        lastHeight = document.body.scrollHeight;
      }
    }
    return { emails: Array.from(emails), phones: Array.from(phones), url: window.location.href };
  }
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === "stopScraping") {
      stopFlag = true;
    }
  });

  function clickNextPage() {
    // Try common selectors for next page
    const selectors = [
      'a[rel="next"]',
      'a.next',
      'button.next',
      'a:contains("Next")',
      'button:contains("Next")',
      'a:contains(">")',
      'button:contains(">")'
    ];
    for (const sel of selectors) {
      let el = null;
      try {
        el = document.querySelector(sel);
      } catch {}
      if (el) {
        el.click();
        return true;
      }
    }
    // Try to find by text
    const links = Array.from(document.querySelectorAll('a,button'));
    for (const el of links) {
      if (/next|more|>|»/i.test(el.textContent) && !el.disabled) {
        el.click();
        return true;
      }
    }
    return false;
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === "scrape") {
      autoScrollAndCollect().then(data => {
        const nextPageClicked = clickNextPage();
        sendResponse({ ...data, nextPageClicked });
        if (nextPageClicked) {
          setTimeout(() => {
            chrome.runtime.sendMessage({ action: "scrapeNextPage" });
          }, 2000);
        }
      });
      return true;
    }
  });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === "scrape") {
      sendResponse(scrapeData());
    }
  });
})();
