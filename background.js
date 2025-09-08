// Listen for navigation completion to trigger scraping
let dataStore = { emails: [], phones: [], sites: [], aggregateEmailCount: 0, aggregatePhoneCount: 0 };
// Track continuous mode per tab
const continuousTabs = new Set();
const RESTRICTED_SCHEMES = ["chrome://", "chrome-extension://", "about:", "file://", "edge://", "moz-extension://"];

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === "saveData") {
    // Merge with latest persisted store in case the service worker restarted
    chrome.storage.local.get(["dataStore"], (res) => {
      const latest = res.dataStore || dataStore || { emails: [], phones: [], sites: [], aggregateEmailCount: 0, aggregatePhoneCount: 0 };

      // Deduplicate per-page and also deduplicate against latest
      const uniquePageEmails = Array.from(new Set((msg.emails || []).filter(Boolean)));
      const uniquePagePhones = Array.from(new Set((msg.phones || []).filter(Boolean)));
      uniquePageEmails.forEach(e => {
        if (!latest.emails.includes(e)) latest.emails.push(e);
      });
      uniquePagePhones.forEach(p => {
        if (!latest.phones.includes(p)) latest.phones.push(p);
      });
      if (msg.url && !latest.sites.includes(msg.url)) {
        latest.sites.push(msg.url);
      }

      // Increment aggregates by this page's unique counts
      const pageEmailCount = uniquePageEmails.length;
      const pagePhoneCount = uniquePagePhones.length;
      latest.aggregateEmailCount = (latest.aggregateEmailCount || 0) + pageEmailCount;
      latest.aggregatePhoneCount = (latest.aggregatePhoneCount || 0) + pagePhoneCount;

      dataStore = latest;
      chrome.storage.local.set({ dataStore }, () => {
        // Broadcast authoritative totals after save
        chrome.runtime.sendMessage({
          action: "totalsUpdate",
          emails: dataStore.aggregateEmailCount || dataStore.emails.length,
          phones: dataStore.aggregatePhoneCount || dataStore.phones.length,
          sites: dataStore.sites.length
        });
        sendResponse({ success: true });
      });
    });
    return true; // async response
  }

  if (msg.action === "getData") {
    chrome.storage.local.get(["dataStore"], (res) => {
      const ds = res.dataStore || { emails: [], phones: [], sites: [], aggregateEmailCount: 0, aggregatePhoneCount: 0 };
      sendResponse(ds);
    });
    return true; // indicate async response
  }

  if (msg.action === "clearData") {
    dataStore = { emails: [], phones: [], sites: [], aggregateEmailCount: 0, aggregatePhoneCount: 0 };
    chrome.storage.local.set({ dataStore });
    // Broadcast zeroed totals immediately so popup updates without reopen
    chrome.runtime.sendMessage({
      action: "totalsUpdate",
      emails: 0,
      phones: 0,
      sites: 0
    });
    sendResponse({ success: true });
  }

  if (msg.action === "updateProgress") {
    // Forward progress updates to popup
    chrome.runtime.sendMessage(msg);
    sendResponse({ success: true });
  }

  // Background-managed continuous mode toggle
  if (msg.action === "setContinuousModeBg") {
    const tabId = msg.tabId || (sender?.tab && sender.tab.id);
    if (typeof tabId === "number") {
      if (msg.enabled) {
        continuousTabs.add(tabId);
      } else {
        continuousTabs.delete(tabId);
      }
      sendResponse({ success: true });
    } else {
      sendResponse({ success: false, error: "No tabId provided" });
    }
  }

  if (msg.action === "stopScrapingBg") {
    const tabId = msg.tabId || (sender?.tab && sender.tab.id);
    if (typeof tabId === "number") {
      continuousTabs.delete(tabId);
      sendResponse({ success: true });
    } else {
      sendResponse({ success: false, error: "No tabId provided" });
    }
  }
});

// Load existing storage when extension starts
chrome.runtime.onStartup.addListener(() => {
  chrome.storage.local.get(["dataStore"], (res) => {
    if (res.dataStore) dataStore = res.dataStore;
  });
});

// When a tab finishes loading and is in continuous mode, inject script and auto-scrape
// Helper: safely send a message to a tab with retries
async function sendMessageWithRetry(tabId, message, maxRetries = 5) {
  return new Promise((resolve) => {
    let attempt = 0;
    const trySend = () => {
      chrome.tabs.sendMessage(tabId, message, (res) => {
        if (chrome.runtime.lastError) {
          attempt++;
          if (attempt >= maxRetries) return resolve(null);
          return setTimeout(trySend, 250);
        }
        resolve(res);
      });
    };
    trySend();
  });
}

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  try {
    if (changeInfo.status !== "complete") return;
    if (!continuousTabs.has(tabId)) return;
    if (!tab || !tab.url || !tab.url.startsWith("http")) return;
    if (RESTRICTED_SCHEMES.some(prefix => tab.url.startsWith(prefix))) return;

    // Inject content script (ignore failures silently)
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    } catch {}

    // Small delay to allow content script to initialize
    await new Promise(r => setTimeout(r, 300));

    // Re-check that tab is still in continuous mode
    if (!continuousTabs.has(tabId)) return;

    // Ensure content script knows continuous mode is on
    await sendMessageWithRetry(tabId, { action: "setContinuousMode", enabled: true }, 5);

    // Trigger scraping automatically; ignore if receiver missing
    await sendMessageWithRetry(tabId, { action: "scrape" }, 8);
  } catch {}
});

// Clean up when tabs are closed
chrome.tabs.onRemoved.addListener((tabId) => {
  if (continuousTabs.has(tabId)) continuousTabs.delete(tabId);
});
