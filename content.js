(() => {
  console.log("Content script loaded");
  // Notify popup that content script is ready
  chrome.runtime.sendMessage({ action: "contentScriptReady" });
  let stopFlag = false;
  let continuousMode = false;
  let isScraping = false;

  async function autoScrollAndCollect() {
    // Fetch current cumulative totals directly from storage to build on
    let baselineEmails = 0;
    let baselinePhones = 0;
    try {
      const stored = await new Promise((resolve) => {
        chrome.storage.local.get(["dataStore"], (res) => resolve(res.dataStore || { emails: [], phones: [] }));
      });
      baselineEmails = Array.isArray(stored.emails) ? stored.emails.length : 0;
      baselinePhones = Array.isArray(stored.phones) ? stored.phones.length : 0;
    } catch {}
    let lastHeight = 0;
    let emails = new Set();
    let phones = new Set();
    let tries = 0;
    const phoneRegex = /\+?\d[\d\s().-]{7,}\d/g;
    
    console.log("Starting auto-scroll and collect...");
    
    // Get initial page height
    const initialHeight = document.body.scrollHeight;
    let currentScrollPosition = 0;
    
    // First, collect data from current view
    const initialText = document.body.innerText;
    (initialText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-z]{2,}/g) || []).forEach(e => emails.add(e));
    (initialText.match(phoneRegex) || []).forEach(p => {
      const cleaned = p.replace(/[^\d+]/g, "");
      if ((cleaned.match(/\d/g) || []).length >= 8 && (/^\+|^0/.test(cleaned))) {
        phones.add(cleaned);
      }
    });
    
    // Send initial progress
    chrome.runtime.sendMessage({ 
      action: "updateProgress", 
      progress: 10, 
      message: "Starting to scroll and collect data...",
      totalEmails: baselineEmails,
      totalPhones: baselinePhones
    });
    
    // Smooth scrolling with progress updates
    while (tries < 30 && !stopFlag) {
      const currentHeight = document.body.scrollHeight;
      const viewportHeight = window.innerHeight;
      const maxScroll = currentHeight - viewportHeight;
      
      // Calculate scroll step (smooth scrolling)
      const scrollStep = Math.max(200, viewportHeight * 0.3);
      currentScrollPosition = Math.min(currentScrollPosition + scrollStep, maxScroll);
      
      // Smooth scroll to position
      window.scrollTo({
        top: currentScrollPosition,
        behavior: 'smooth'
      });
      
      // Wait for smooth scroll to complete
      await new Promise(r => setTimeout(r, 900));
      
      // Wait a bit more for any dynamic content to load
      await new Promise(r => setTimeout(r, 600));
      
      // Check if page height changed (new content loaded)
      const newHeight = document.body.scrollHeight;
      if (newHeight > currentHeight) {
        tries = 0; // Reset tries if new content was loaded
        lastHeight = newHeight;
        // Adjust scroll position if page grew
        if (currentScrollPosition + viewportHeight < newHeight) {
          currentScrollPosition = Math.min(currentScrollPosition, newHeight - viewportHeight);
        }
      } else {
        tries++;
      }
      
      // Collect data from newly visible content
      const text = document.body.innerText;
      (text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-z]{2,}/g) || []).forEach(e => emails.add(e));
      (text.match(phoneRegex) || []).forEach(p => {
        const cleaned = p.replace(/[^\d+]/g, "");
        if ((cleaned.match(/\d/g) || []).length >= 8 && (/^\+|^0/.test(cleaned))) {
          phones.add(cleaned);
        }
      });
      
      // Calculate and send progress
      const denominator = Math.max(1, maxScroll);
      const progress = Math.min(90, 10 + (currentScrollPosition / denominator) * 80);
      chrome.runtime.sendMessage({ 
        action: "updateProgress", 
        progress: Math.round(progress), 
        message: `Scrolling... Found ${emails.size} emails, ${phones.size} phones`
      });
      
      // If we've reached the bottom and no new content is loading, break
      if (currentScrollPosition >= maxScroll - 100) {
        tries++;
      }
    }
    
    // Final progress update
    chrome.runtime.sendMessage({ 
      action: "updateProgress", 
      progress: 100, 
      message: `Scraping complete! Found ${emails.size} emails and ${phones.size} phones`
    });
    
    console.log(`Auto-scroll completed. Found ${emails.size} emails and ${phones.size} phones`);
    return { emails: Array.from(emails), phones: Array.from(phones), url: window.location.href };
  }

  function clickNextPage() {
    console.log("Looking for next page button...");
    
    // Try common selectors for next page
    const selectors = [
      'a[rel="next"]',
      'a.next',
      'button.next',
      'a[aria-label*="next" i]',
      'button[aria-label*="next" i]',
      '.pagination a:last-child',
      '.pagination button:last-child',
      '.pager a:last-child',
      '.pager button:last-child'
    ];
    
    for (const sel of selectors) {
      let el = null;
      try {
        el = document.querySelector(sel);
      } catch {}
      if (el && !el.disabled && el.offsetParent !== null && el.offsetWidth > 0 && el.offsetHeight > 0) {
        console.log("Found next page element by selector:", sel, el);
        el.click();
        return true;
      }
    }
    
    // Try to find by text content (more comprehensive)
    const links = Array.from(document.querySelectorAll('a,button'));
    for (const el of links) {
      const text = el.textContent.trim().toLowerCase();
      if ((/next|more|>|»|forward|continue|suivant|siguiente|weiter|次へ|다음/i.test(text)) && 
          !el.disabled && el.offsetParent !== null && el.offsetWidth > 0 && el.offsetHeight > 0) {
        console.log("Found next page element by text:", text, el);
        el.click();
        return true;
      }
    }
    
    // Try to find by href patterns (page numbers, pagination)
    const hrefSelectors = [
      'a[href*="page="]',
      'a[href*="p="]',
      'a[href*="/page/"]',
      'a[href*="?page"]',
      'a[href*="&page"]'
    ];
    
    for (const sel of hrefSelectors) {
      const elements = Array.from(document.querySelectorAll(sel));
      for (const el of elements) {
        if (el.offsetParent !== null && !el.disabled && el.offsetWidth > 0 && el.offsetHeight > 0) {
          // Check if this looks like a "next" link (higher page number, or contains "next" in text)
          const href = el.href;
          const text = el.textContent.trim().toLowerCase();
          const currentUrl = window.location.href;
          
          // If it's a higher page number or contains "next" text
          if (/next|more|>|»/i.test(text) || 
              (href.match(/[?&]page=(\d+)/) && currentUrl.match(/[?&]page=(\d+)/) && 
               parseInt(href.match(/[?&]page=(\d+)/)[1]) > parseInt(currentUrl.match(/[?&]page=(\d+)/)[1]))) {
            console.log("Found next page element by href pattern:", href, el);
            el.click();
            return true;
          }
        }
      }
    }
    
    // Try to find pagination container and look for the last/next button
    const paginationContainers = document.querySelectorAll('.pagination, .pager, .page-nav, [class*="pagination"], [class*="pager"]');
    for (const container of paginationContainers) {
      const buttons = Array.from(container.querySelectorAll('a, button'));
      const lastButton = buttons[buttons.length - 1];
      if (lastButton && !lastButton.disabled && lastButton.offsetParent !== null && 
          lastButton.offsetWidth > 0 && lastButton.offsetHeight > 0) {
        console.log("Found next page element in pagination container:", lastButton);
        lastButton.click();
        return true;
      }
    }
    
    console.log("No next page button found");
    return false;
  }

  // Single message listener for all actions
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === "stopScraping") {
      stopFlag = true;
      continuousMode = false;
      isScraping = false;
      sendResponse({ success: true });
    } else if (msg.action === "scrape") {
      stopFlag = false; // reset stop flag on new scrape
      if (isScraping) {
        sendResponse({ error: "Already scraping" });
        return;
      }
      
      isScraping = true;
      autoScrollAndCollect().then(data => {
        const nextPageClicked = clickNextPage();
        sendResponse({ ...data, nextPageClicked });
        
        // If next page was clicked, wait for navigation and auto-scrape
        if (nextPageClicked && continuousMode) {
          console.log("Next page clicked, waiting for navigation...");
          waitForPageLoadAndScrape();
        } else {
          isScraping = false;
        }
      }).catch(error => {
        console.error("Scraping error:", error);
        isScraping = false;
        sendResponse({ error: error.message });
      });
      return true; // Keep message channel open for async response
    } else if (msg.action === "setContinuousMode") {
      continuousMode = msg.enabled;
      sendResponse({ success: true });
    }
  });

  // Helper function to wait for page load and continue scraping
  function waitForPageLoadAndScrape() {
    let attempts = 0;
    const maxAttempts = 20; // Maximum 10 seconds wait
    
    const checkPageLoaded = () => {
      attempts++;
      
      // Check if page is ready and has content
      const isPageReady = document.readyState === 'complete' && 
                         document.body && 
                         document.body.children.length > 0 &&
                         !stopFlag;
      
      if (isPageReady || attempts >= maxAttempts) {
        console.log("Page loaded, starting auto-scrape... (attempts:", attempts, ")");
        
        // Send progress update to popup
        chrome.runtime.sendMessage({ 
          action: "updateProgress", 
          progress: 5, 
          message: "Auto-scraping next page..." 
        });
        
        // Wait a bit more for dynamic content to load
        setTimeout(() => {
          autoScrollAndCollect().then(async (newData) => {
            // Save and wait for confirmation before proceeding
            await new Promise((resolve) => {
              chrome.runtime.sendMessage({ 
                action: "saveData", 
                emails: newData.emails, 
                phones: newData.phones, 
                url: newData.url 
              }, () => resolve());
            });

            // After save, emit a pull for latest totals so popup updates immediately
            chrome.runtime.sendMessage({ action: "getData" }, () => {});
            
            // If in continuous mode, try to go to next page again
            if (continuousMode && !stopFlag) {
              setTimeout(() => {
                const nextPage = clickNextPage();
                if (nextPage) {
                  console.log("Found next page, continuing...");
                  waitForPageLoadAndScrape();
                } else {
                  isScraping = false;
                  console.log("No more pages found, stopping continuous mode");
                  // Send final progress update
                  chrome.runtime.sendMessage({ 
                    action: "updateProgress", 
                    progress: 100, 
                    message: "Continuous scraping completed!" 
                  });
                }
              }, 2000);
            } else {
              isScraping = false;
              // Send final progress update
              chrome.runtime.sendMessage({ 
                action: "updateProgress", 
                progress: 100, 
                message: "Scraping completed!" 
              });
            }
          }).catch(error => {
            console.error("Auto-scrape error:", error);
            isScraping = false;
            // Send error progress update
            chrome.runtime.sendMessage({ 
              action: "updateProgress", 
              progress: 0, 
              message: "Error during auto-scraping: " + error.message 
            });
          });
        }, 2000); // Wait for page to fully render
      } else if (!stopFlag) {
        setTimeout(checkPageLoaded, 500);
      } else {
        isScraping = false;
      }
    };
    checkPageLoaded();
  }
})();
