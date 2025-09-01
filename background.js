let dataStore = { emails: [], phones: [], sites: [] };

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === "saveData") {
    // Save scraped results
    msg.emails.forEach(e => {
      if (!dataStore.emails.includes(e)) dataStore.emails.push(e);
    });
    msg.phones.forEach(p => {
      if (!dataStore.phones.includes(p)) dataStore.phones.push(p);
    });
    if (!dataStore.sites.includes(msg.url)) {
      dataStore.sites.push(msg.url);
    }

    chrome.storage.local.set({ dataStore });
    sendResponse({ success: true });
  }

  if (msg.action === "getData") {
    chrome.storage.local.get(["dataStore"], (res) => {
      sendResponse(res.dataStore || { emails: [], phones: [], sites: [] });
    });
    return true; // indicate async response
  }

  if (msg.action === "clearData") {
    dataStore = { emails: [], phones: [], sites: [] };
    chrome.storage.local.set({ dataStore });
    sendResponse({ success: true });
  }
});

// Load existing storage when extension starts
chrome.runtime.onStartup.addListener(() => {
  chrome.storage.local.get(["dataStore"], (res) => {
    if (res.dataStore) dataStore = res.dataStore;
  });
});
