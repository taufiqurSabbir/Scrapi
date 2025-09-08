// Initialize element references first
const emailCountEl = document.getElementById("emailCount");
const phoneCountEl = document.getElementById("phoneCount");
const sitesEl = document.getElementById("sites");
const statusEl = document.getElementById("status");

// Global variables
let stopRequested = false;
let continuousMode = false;
let pollTimer = null;

// Helper functions
function setStatus(msg, type = "default") {
  if (statusEl) {
    statusEl.textContent = msg;
    statusEl.className = `status ${type}`;
  }
}

function updateProgress(progress, message, emails = 0, phones = 0) {
  const progressContainer = document.getElementById("progressContainer");
  const progressFill = document.getElementById("progressFill");
  const progressPercentage = document.getElementById("progressPercentage");
  const progressMessage = document.getElementById("progressMessage");
  
  if (progress > 0) {
    progressContainer.classList.add("active");
    progressFill.style.width = `${progress}%`;
    progressPercentage.textContent = `${progress}%`;
    progressMessage.textContent = message;
  } else {
    progressContainer.classList.remove("active");
  }
}

function hideProgress() {
  const progressContainer = document.getElementById("progressContainer");
  progressContainer.classList.remove("active");
}

function refreshUI(data) {
  if (!data) data = { emails: [], phones: [], sites: [] };

  // Do not overwrite counters here; they are driven by polling and totalsUpdate

  sitesEl.innerHTML = "";
  if (data.sites && data.sites.length > 0) {
    data.sites.forEach(site => {
      const chip = document.createElement("div");
      chip.className = "site-chip";
      chip.textContent = new URL(site).hostname;
      sitesEl.appendChild(chip);
    });
  } else {
    const emptyMsg = document.createElement("div");
    emptyMsg.className = "site-chip";
    emptyMsg.textContent = "No sites scraped yet";
    emptyMsg.style.opacity = "0.6";
    sitesEl.appendChild(emptyMsg);
  }
}

// Helper function to ensure content script is injected
async function ensureContentScript(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tabId },
      files: ["content.js"]
    });
    return true;
  } catch (err) {
    console.error("Failed to inject content script:", err);
    return false;
  }
}

// Event Listeners
document.getElementById("nextBtn").addEventListener("click", async () => {
  setStatus("Moving to next page and scraping...", "warning");
  updateProgress(5, "Navigating to next page...");
  let [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  // Skip restricted pages where content scripts can't run
  const restricted = [
    "chrome://", "chrome-extension://", "about:", "file://", "edge://", "moz-extension://"
  ];
  if (!tab?.url || !tab.url.startsWith("http") || restricted.some(prefix => tab.url.startsWith(prefix))) {
    setStatus("Cannot scrape this page 🚫", "error");
    hideProgress();
    return;
  }

  // Ensure content script is loaded
  if (!(await ensureContentScript(tab.id))) {
    setStatus("Failed to load content script ❌", "error");
    hideProgress();
    return;
  }

  // Wait a bit for content script to be ready
  await new Promise(resolve => setTimeout(resolve, 500));

  // Send message with retry logic
  const sendMessageWithRetry = async (tabId, message, maxRetries = 3) => {
    for (let i = 0; i < maxRetries; i++) {
      try {
        return new Promise((resolve, reject) => {
          chrome.tabs.sendMessage(tabId, message, (res) => {
            if (chrome.runtime.lastError) {
              reject(new Error(chrome.runtime.lastError.message));
            } else {
              resolve(res);
            }
          });
        });
      } catch (error) {
        if (i === maxRetries - 1) throw error;
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }
  };

  try {
    const res = await sendMessageWithRetry(tab.id, { action: "scrape" });
    
    if (res && !res.error) {
      chrome.runtime.sendMessage(
        { action: "saveData", emails: res.emails, phones: res.phones, url: res.url },
        () => {
          chrome.runtime.sendMessage({ action: "getData" }, (data) => {
            refreshUI(data);
            hideProgress();
            if (res.nextPageClicked) {
              if (continuousMode) {
                setStatus("Moving to next page and auto-scraping...", "warning");
              } else {
                setStatus("Moved to next page ✅", "success");
              }
            } else {
              setStatus("Scraping finished (no more pages) ✅", "success");
            }
          });
        }
      );
    } else if (res && res.error) {
      setStatus("Error: " + res.error, "error");
      hideProgress();
    } else {
      setStatus("Nothing found ❌", "error");
      hideProgress();
    }
  } catch (error) {
    setStatus("Error: " + error.message, "error");
    hideProgress();
  }
});

// Listen for auto-scraped data from next page and progress updates
chrome.runtime.onMessage.addListener(async (msg, sender, sendResponse) => {
  if (msg.action === "saveData") {
    // This is auto-scraped data from the next page; do not re-save here.
    chrome.runtime.sendMessage({ action: "getData" }, (data) => {
      refreshUI(data);
      setStatus("Auto-scraped next page ✅", "success");
    });
  } else if (msg.action === "updateProgress") {
    updateProgress(msg.progress, msg.message);
  } else if (msg.action === "totalsUpdate") {
    // Authoritative totals from background after save
    if (typeof msg.emails === "number") document.getElementById("emailCount").textContent = msg.emails;
    if (typeof msg.phones === "number") document.getElementById("phoneCount").textContent = msg.phones;
    chrome.runtime.sendMessage({ action: "getData" }, (data) => refreshUI(data));
  }
});

// Continuous mode toggle
document.getElementById("continuousBtn").addEventListener("click", async () => {
  let [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  
  // Skip restricted pages where content scripts can't run
  const restricted = [
    "chrome://", "chrome-extension://", "about:", "file://", "edge://", "moz-extension://"
  ];
  if (!tab?.url || !tab.url.startsWith("http") || restricted.some(prefix => tab.url.startsWith(prefix))) {
    setStatus("Cannot enable on this page 🚫", "error");
    return;
  }

  // Ensure content script is loaded
  if (!(await ensureContentScript(tab.id))) {
    setStatus("Failed to load content script ❌");
    return;
  }
  
  // Wait for content script to be ready
  await new Promise(resolve => setTimeout(resolve, 500));
  
  continuousMode = !continuousMode;
  const btn = document.getElementById("continuousBtn");
  if (continuousMode) {
    btn.innerHTML = '<span class="icon">🔄</span> Continuous Mode: ON';
    btn.className = "btn btn-danger mode-btn";
    setStatus("Continuous mode enabled - will auto-scrape multiple pages", "warning");
    // Start polling authoritative totals while running
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      chrome.runtime.sendMessage({ action: "getData" }, (data) => {
        if (!data) return;
        if (typeof data.aggregateEmailCount === "number") {
          document.getElementById("emailCount").textContent = data.aggregateEmailCount;
        } else if (Array.isArray(data.emails)) {
          document.getElementById("emailCount").textContent = data.emails.length;
        }
        if (typeof data.aggregatePhoneCount === "number") {
          document.getElementById("phoneCount").textContent = data.aggregatePhoneCount;
        } else if (Array.isArray(data.phones)) {
          document.getElementById("phoneCount").textContent = data.phones.length;
        }
      });
    }, 1000);
  } else {
    btn.innerHTML = '<span class="icon">🔄</span> Continuous Mode: OFF';
    btn.className = "btn btn-success mode-btn";
    setStatus("Continuous mode disabled", "success");
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }
  
  // Send the mode to content script with retry
  try {
    const sendMessageWithRetry = async (tabId, message, maxRetries = 3) => {
      for (let i = 0; i < maxRetries; i++) {
        try {
          return new Promise((resolve, reject) => {
            chrome.tabs.sendMessage(tabId, message, (res) => {
              if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message));
              } else {
                resolve(res);
              }
            });
          });
        } catch (error) {
          if (i === maxRetries - 1) throw error;
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
      }
    };
    
    await sendMessageWithRetry(tab.id, { action: "setContinuousMode", enabled: continuousMode });
    // Also inform background so it can auto-trigger on navigation
    chrome.runtime.sendMessage({ action: "setContinuousModeBg", enabled: continuousMode, tabId: tab.id });
  } catch (error) {
    setStatus("Error setting continuous mode: " + error.message, "error");
  }
});

document.getElementById("stopBtn").addEventListener("click", async () => {
  stopRequested = true;
  continuousMode = false;
  
  // Reset continuous mode button
  const continuousBtn = document.getElementById("continuousBtn");
  continuousBtn.innerHTML = '<span class="icon">🔄</span> Continuous Mode: OFF';
  continuousBtn.className = "btn btn-success mode-btn";
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  
  let [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  
  // Skip restricted pages where content scripts can't run
  const restricted = [
    "chrome://", "chrome-extension://", "about:", "file://", "edge://", "moz-extension://"
  ];
  if (!tab?.url || !tab.url.startsWith("http") || restricted.some(prefix => tab.url.startsWith(prefix))) {
    setStatus("Stopped 🛑", "success");
    hideProgress();
    return;
  }
  
  try {
    const sendMessageWithRetry = async (tabId, message, maxRetries = 3) => {
      for (let i = 0; i < maxRetries; i++) {
        try {
          return new Promise((resolve, reject) => {
            chrome.tabs.sendMessage(tabId, message, (res) => {
              if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message));
              } else {
                resolve(res);
              }
            });
          });
        } catch (error) {
          if (i === maxRetries - 1) throw error;
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
      }
    };
    
    await sendMessageWithRetry(tab.id, { action: "stopScraping" });
    chrome.runtime.sendMessage({ action: "stopScrapingBg", tabId: tab.id });
    setStatus("Stopped 🛑", "success");
    hideProgress();
  } catch (error) {
    setStatus("Error stopping: " + error.message, "error");
  }
});

document.getElementById("scrapeBtn").addEventListener("click", async () => {
  stopRequested = false;
  setStatus("Starting scrape...", "warning");
  updateProgress(5, "Initializing scraper...");
  
  let [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  // skip restricted pages
  const restricted = [
    "chrome://", "chrome-extension://", "about:", "file://", "edge://", "moz-extension://"
  ];
  if (!tab.url.startsWith("http") || restricted.some(prefix => tab.url.startsWith(prefix))) {
    setStatus("Cannot scrape this page 🚫", "error");
    hideProgress();
    return;
  }

  try {
    // inject script first
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["content.js"]
    });
    
    // Wait for content script to be ready
    await new Promise(resolve => setTimeout(resolve, 500));
    
    // Send message with retry logic
    const sendMessageWithRetry = async (tabId, message, maxRetries = 3) => {
      for (let i = 0; i < maxRetries; i++) {
        try {
          return new Promise((resolve, reject) => {
            chrome.tabs.sendMessage(tabId, message, (res) => {
              if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message));
              } else {
                resolve(res);
              }
            });
          });
        } catch (error) {
          if (i === maxRetries - 1) throw error;
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
      }
    };

    const res = await sendMessageWithRetry(tab.id, { action: "scrape" });
    
    if (res && !res.error) {
      chrome.runtime.sendMessage(
        { action: "saveData", emails: res.emails, phones: res.phones, url: res.url },
        () => {
          chrome.runtime.sendMessage({ action: "getData" }, (data) => {
            refreshUI(data);
            hideProgress();
            if (res.nextPageClicked) {
              setStatus("Moving to next page...", "warning");
            } else {
              setStatus("Scraping finished (no more pages) ✅", "success");
            }
          });
        }
      );
    } else if (res && res.error) {
      setStatus("Error: " + res.error, "error");
      hideProgress();
    } else {
      setStatus("Nothing found ❌", "error");
      hideProgress();
    }
  } catch (err) {
    console.error(err);
    setStatus("Injection failed or not allowed on this page ❌", "error");
    hideProgress();
  }
});

document.getElementById("downloadBtn").addEventListener("click", () => {
  chrome.runtime.sendMessage({ action: "getData" }, (data) => {
    if (!data || (!data.emails.length && !data.phones.length)) {
      setStatus("No data to download ❌", "error");
      return;
    }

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

    setStatus("CSV Downloaded 📂", "success");
  });
});

document.getElementById("clearBtn").addEventListener("click", () => {
  chrome.runtime.sendMessage({ action: "clearData" }, () => {
    // Immediately reflect zeroed counters in UI
    const emailCnt = document.getElementById("emailCount");
    const phoneCnt = document.getElementById("phoneCount");
    if (emailCnt) emailCnt.textContent = 0;
    if (phoneCnt) phoneCnt.textContent = 0;
    refreshUI({ emails: [], phones: [], sites: [] });
    setStatus("Data cleared 🗑️", "success");
  });
});

// load data on popup open
chrome.runtime.sendMessage({ action: "getData" }, (data) => {
  // Prefer aggregate counts when available (even zero)
  if (data && typeof data.aggregateEmailCount === "number") {
    document.getElementById("emailCount").textContent = data.aggregateEmailCount;
  } else if (data && Array.isArray(data.emails)) {
    document.getElementById("emailCount").textContent = data.emails.length;
  }
  if (data && typeof data.aggregatePhoneCount === "number") {
    document.getElementById("phoneCount").textContent = data.aggregatePhoneCount;
  } else if (data && Array.isArray(data.phones)) {
    document.getElementById("phoneCount").textContent = data.phones.length;
  }
  refreshUI(data);
});
