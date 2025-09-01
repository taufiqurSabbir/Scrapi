chrome.runtime.onMessage.addListener(async (msg, sender, sendResponse) => {
  if (msg.action === "scrapeNextPage") {
    let [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    // Wait for navigation to complete
    setTimeout(() => {
      chrome.tabs.sendMessage(tab.id, { action: "scrape" }, (res) => {
        if (chrome.runtime.lastError) {
          setStatus("Error: " + chrome.runtime.lastError.message);
          return;
        }
        if (res) {
          chrome.runtime.sendMessage(
            { action: "saveData", emails: res.emails, phones: res.phones, url: res.url },
            () => {
              chrome.runtime.sendMessage({ action: "getData" }, (data) => {
                refreshUI(data);
                setStatus("Scraping complete ✅");
              });
            }
          );
        } else {
          setStatus("Nothing found ❌");
        }
      });
    }, 2000); // Wait 2s for page navigation
  }
});
let stopRequested = false;

document.getElementById("stopBtn").addEventListener("click", async () => {
  stopRequested = true;
  let [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  chrome.tabs.sendMessage(tab.id, { action: "stopScraping" });
  setStatus("Stopped 🛑");
});
const emailCountEl = document.getElementById("emailCount");
const phoneCountEl = document.getElementById("phoneCount");
const sitesEl = document.getElementById("sites");
const statusEl = document.getElementById("status");

function setStatus(msg) {
  if (statusEl) statusEl.textContent = msg;
}

function refreshUI(data) {
  if (!data) data = { emails: [], phones: [], sites: [] };

  emailCountEl.textContent = data.emails?.length || 0;
  phoneCountEl.textContent = data.phones?.length || 0;

  sitesEl.innerHTML = "";
  (data.sites || []).forEach(site => {
    const chip = document.createElement("div");
    chip.className = "chip";
    chip.textContent = new URL(site).hostname;
    sitesEl.appendChild(chip);
  });
}

document.getElementById("scrapeBtn").addEventListener("click", async () => {
  stopRequested = false;
  setStatus("Scraping...");
  let [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  // skip restricted pages
  const restricted = [
    "chrome://", "chrome-extension://", "about:", "file://", "edge://", "moz-extension://"
  ];
  if (!tab.url.startsWith("http") || restricted.some(prefix => tab.url.startsWith(prefix))) {
    setStatus("Cannot scrape this page 🚫");
    return;
  }

  try {
    // inject script first
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["content.js"]
    }).then(() => {
      // Directly send scrape message
      chrome.tabs.sendMessage(tab.id, { action: "scrape" }, (res) => {
        if (chrome.runtime.lastError) {
          setStatus("Error: " + chrome.runtime.lastError.message);
          return;
        }
        if (res) {
          chrome.runtime.sendMessage(
            { action: "saveData", emails: res.emails, phones: res.phones, url: res.url },
            () => {
              chrome.runtime.sendMessage({ action: "getData" }, (data) => {
                refreshUI(data);
                if (res.nextPageClicked) {
                  setStatus("Moving to next page...");
                } else {
                  setStatus("Scraping finished (no more pages) ✅");
                }
              });
            }
          );
        } else {
          setStatus("Nothing found ❌");
        }
      });
    }).catch((err) => {
      console.error(err);
      setStatus("Injection failed or not allowed on this page ❌");
    });
  } catch (err) {
    console.error(err);
    setStatus("Injection failed ❌");
  }
});

document.getElementById("downloadBtn").addEventListener("click", () => {
  chrome.runtime.sendMessage({ action: "getData" }, (data) => {
    if (!data) return;

    let csv = "Email,Phone\n";
    const emails = data.emails.filter(e => !!e);
    const phones = data.phones.filter(p => !!p);
    const maxLen = Math.max(emails.length, phones.length);
    for (let i = 0; i < maxLen; i++) {
      const email = emails[i] || "";
      const phone = phones[i] || "";
      if (email || phone) {
        csv += `${email},${phone}\n`;
      }
    }

    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);

    chrome.downloads.download({
      url: url,
      filename: "scraped_data.csv"
    });

    setStatus("CSV Downloaded 📂");
  });
});

document.getElementById("clearBtn").addEventListener("click", () => {
  chrome.runtime.sendMessage({ action: "clearData" }, () => {
    refreshUI({ emails: [], phones: [], sites: [] });
    setStatus("Data cleared 🗑️");
  });
});

// load data on popup open
chrome.runtime.sendMessage({ action: "getData" }, (data) => {
  refreshUI(data);
});
