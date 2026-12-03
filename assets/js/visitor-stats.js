(function () {
  "use strict";

  var CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes session cache

  /**
   * Format a Date object as YYYY-MM-DD in local time.
   * @param {Date} date
   * @returns {string}
   */
  function formatYMD(date) {
    var y = date.getFullYear();
    var m = String(date.getMonth() + 1).padStart(2, "0");
    var d = String(date.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + d;
  }

  /**
   * Format YYYY-MM-DD as MM-DD for compact chart labels.
   * @param {string} ymd
   * @returns {string}
   */
  function formatShortDate(ymd) {
    if (!ymd || ymd.length < 10) return ymd || "-";
    return ymd.slice(5, 10);
  }

  /**
   * Return a new Date shifted by `days`.
   * @param {Date} base
   * @param {number} days
   * @returns {Date}
   */
  function addDays(base, days) {
    var copy = new Date(base.getFullYear(), base.getMonth(), base.getDate());
    copy.setDate(copy.getDate() + days);
    return copy;
  }

  /**
   * Format integer for KPI display.
   * @param {number|null|undefined} num
   * @returns {string}
   */
  function formatNumber(num) {
    if (typeof num !== "number" || isNaN(num)) return "--";
    if (num >= 100000) {
      return (num / 1000).toFixed(1).replace(/\.0$/, "") + "k";
    }
    return num.toLocaleString("en-US");
  }

  /**
   * Parse GoatCounter formatted count string (e.g. "1,234") into integer.
   * @param {string|number} raw
   * @returns {number}
   */
  function parseCount(raw) {
    if (typeof raw === "number") return raw;
    if (!raw) return 0;
    var digits = String(raw).replace(/[^0-9]/g, "");
    return digits ? parseInt(digits, 10) : 0;
  }

  /**
   * Fetch a single range count from GoatCounter public JSON endpoint.
   * Returns 0 on HTTP 404 (no hits recorded for that range yet).
   * @param {string} gcCode
   * @param {string} [startYMD]
   * @param {string} [endYMD]
   * @returns {Promise<number>}
   */
  function fetchGoatCounterCount(gcCode, startYMD, endYMD) {
    var baseUrl = "https://" + encodeURIComponent(gcCode) + ".goatcounter.com/counter/TOTAL.json";
    var params = [];
    if (startYMD) params.push("start=" + encodeURIComponent(startYMD));
    if (endYMD) params.push("end=" + encodeURIComponent(endYMD));
    var url = params.length ? baseUrl + "?" + params.join("&") : baseUrl;

    return fetch(url, { mode: "cors", credentials: "omit" }).then(function (resp) {
      if (resp.status === 404) {
        return 0;
      }
      if (!resp.ok) {
        var err = new Error("HTTP " + resp.status);
        err.status = resp.status;
        throw err;
      }
      return resp.json().then(function (payload) {
        return parseCount(payload && payload.count);
      });
    });
  }

  /**
   * Fetch live total, 30d, 7d, today, and daily breakdown from GoatCounter.
   * @param {string} gcCode
   * @param {number} recentDays
   * @returns {Promise<object>}
   */
  function fetchLiveStats(gcCode, recentDays) {
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var tomorrowYMD = formatYMD(addDays(today, 1));
    var start30YMD = formatYMD(addDays(today, -29));
    var daysCount = Math.max(1, Math.min(14, recentDays || 7));

    var dayQueries = [];
    for (var offset = daysCount - 1; offset >= 0; offset--) {
      var dStart = addDays(today, -offset);
      var dEnd = addDays(dStart, 1);
      dayQueries.push({
        date: formatYMD(dStart),
        short_date: formatShortDate(formatYMD(dStart)),
        promise: fetchGoatCounterCount(gcCode, formatYMD(dStart), formatYMD(dEnd))
      });
    }

    var totalPromise = fetchGoatCounterCount(gcCode);
    var monthPromise = fetchGoatCounterCount(gcCode, start30YMD, tomorrowYMD);
    var needSeparate7d = daysCount < 7;
    var weekPromise = needSeparate7d
      ? fetchGoatCounterCount(gcCode, formatYMD(addDays(today, -6)), tomorrowYMD)
      : Promise.resolve(null);

    return Promise.all([
      totalPromise,
      monthPromise,
      weekPromise,
      Promise.all(
        dayQueries.map(function (q) {
          return q.promise.then(function (views) {
            return { date: q.date, short_date: q.short_date, views: views };
          });
        })
      )
    ]).then(function (results) {
      var total = results[0];
      var last30 = results[1];
      var sepWeek = results[2];
      var daily = results[3];

      var todayViews = daily.length ? daily[daily.length - 1].views : 0;
      var last7 = needSeparate7d
        ? sepWeek
        : daily.slice(-7).reduce(function (acc, item) {
            return acc + item.views;
          }, 0);

      return {
        source: "live",
        today: todayViews,
        last_7_days: last7,
        last_30_days: last30,
        total: total,
        daily: daily,
        updated_at: new Date().toISOString()
      };
    });
  }

  /**
   * Render stats payload into the sidebar card DOM.
   * @param {HTMLElement} card
   * @param {object} data
   * @param {number} recentDays
   * @param {string} lang
   */
  function renderStatsCard(card, data, recentDays, lang) {
    if (!data) return;

    var isZh = lang === "zh";
    var elToday = card.querySelector("#ac-stat-today");
    var el7d = card.querySelector("#ac-stat-7d");
    var el30d = card.querySelector("#ac-stat-30d");
    var elTotal = card.querySelector("#ac-stat-total");
    var elBars = card.querySelector("#ac-stats-bars");
    var elReadout = card.querySelector("#ac-stats-readout");
    var elFooter = card.querySelector("#ac-stats-footer");
    var elLiveDot = card.querySelector("#ac-stats-live-dot");

    if (elToday) elToday.textContent = formatNumber(data.today);
    if (el7d) el7d.textContent = formatNumber(data.last_7_days);
    if (el30d) el30d.textContent = formatNumber(data.last_30_days);
    if (elTotal) elTotal.textContent = formatNumber(data.total);

    if (elLiveDot) {
      if (data.source === "live") {
        elLiveDot.classList.add("is-live");
      } else {
        elLiveDot.classList.remove("is-live");
      }
    }

    var dailyList = Array.isArray(data.daily) ? data.daily.slice(-recentDays) : [];
    if (elBars && dailyList.length > 0) {
      var maxViews = dailyList.reduce(function (mx, item) {
        return Math.max(mx, item.views || 0);
      }, 0);

      var avgViews = Math.round(
        dailyList.reduce(function (sum, item) {
          return sum + (item.views || 0);
        }, 0) / dailyList.length
      );
      var defaultReadout = isZh
        ? "日均 " + formatNumber(avgViews)
        : "Avg " + formatNumber(avgViews) + "/d";

      if (elReadout) elReadout.textContent = defaultReadout;

      elBars.innerHTML = "";
      dailyList.forEach(function (item, idx) {
        var views = item.views || 0;
        var ratio = maxViews > 0 ? Math.round((views / maxViews) * 100) : 0;
        var heightPct = views > 0 ? Math.max(12, ratio) : 6;
        var isToday = idx === dailyList.length - 1;

        var col = document.createElement("div");
        col.className = "ac-stats-bar-col" + (isToday ? " is-today" : "");
        col.setAttribute("tabindex", "0");
        var labelText = item.short_date || formatShortDate(item.date);
        var ariaText = labelText + ": " + views + (isZh ? " 次访问" : " views");
        col.setAttribute("aria-label", ariaText);
        col.setAttribute("title", ariaText);

        var track = document.createElement("div");
        track.className = "ac-stats-bar-track";

        var fill = document.createElement("div");
        fill.className = "ac-stats-bar-fill" + (views === 0 ? " is-zero" : "");
        fill.style.height = heightPct + "%";

        var lbl = document.createElement("span");
        lbl.className = "ac-stats-bar-label";
        // For 14-day view, show every other day label to keep spacing crisp
        if (dailyList.length > 8 && idx % 2 === 1 && !isToday) {
          lbl.textContent = "";
        } else {
          lbl.textContent = labelText.slice(-2);
        }

        track.appendChild(fill);
        col.appendChild(track);
        col.appendChild(lbl);

        var showDayReadout = function () {
          if (elReadout) {
            elReadout.textContent =
              labelText + " · " + formatNumber(views) + (isZh ? " 次" : " views");
            elReadout.classList.add("is-active");
          }
        };
        var resetReadout = function () {
          if (elReadout) {
            elReadout.textContent = defaultReadout;
            elReadout.classList.remove("is-active");
          }
        };

        col.addEventListener("mouseenter", showDayReadout);
        col.addEventListener("focus", showDayReadout);
        col.addEventListener("mouseleave", resetReadout);
        col.addEventListener("blur", resetReadout);

        elBars.appendChild(col);
      });
    }

    if (elFooter && data.updated_at) {
      var dateStr = String(data.updated_at).slice(0, 10);
      var noteEl = elFooter.querySelector(".ac-stats-note");
      if (noteEl) {
        if (data.source === "live") {
          noteEl.textContent = isZh ? "GoatCounter 实时数据" : "Live via GoatCounter";
        } else {
          noteEl.textContent = isZh ? "同步于 " + dateStr : "Synced " + dateStr;
        }
      }
    }
  }

  /**
   * Read static analytics JSON embedded at Jekyll build time (if present).
   * @returns {object|null}
   */
  function readStaticStats() {
    var el = document.getElementById("ac-visitor-static-data");
    if (!el) return null;
    try {
      var parsed = JSON.parse(el.textContent || "{}");
      if (parsed && typeof parsed === "object" && (parsed.total !== undefined || parsed.daily)) {
        parsed.source = "static";
        return parsed;
      }
    } catch (_e) {
      return null;
    }
    return null;
  }

  function initVisitorStats() {
    var card = document.getElementById("ac-visitor-stats-card");
    if (!card) return;

    var gcCode = (card.getAttribute("data-gc-code") || "").trim();
    var recentDays = parseInt(card.getAttribute("data-recent-days") || "7", 10) || 7;
    var lang = card.getAttribute("data-lang") || "en";
    var isZh = lang === "zh";

    var staticData = readStaticStats();
    if (staticData) {
      renderStatsCard(card, staticData, recentDays, lang);
    }

    if (!gcCode) return;

    var cacheKey = "ac_gc_stats_" + gcCode + "_" + recentDays;
    try {
      var cachedRaw = sessionStorage.getItem(cacheKey);
      if (cachedRaw) {
        var cached = JSON.parse(cachedRaw);
        if (cached && cached.ts && Date.now() - cached.ts < CACHE_TTL_MS && cached.data) {
          renderStatsCard(card, cached.data, recentDays, lang);
          return;
        }
      }
    } catch (_e) {
      // Ignore storage restrictions
    }

    fetchLiveStats(gcCode, recentDays)
      .then(function (liveData) {
        renderStatsCard(card, liveData, recentDays, lang);
        try {
          sessionStorage.setItem(
            cacheKey,
            JSON.stringify({ ts: Date.now(), data: liveData })
          );
        } catch (_e) {
          // Ignore storage quota errors
        }
      })
      .catch(function (err) {
        // Keep static snapshot if available; otherwise show unobtrusive fallback note
        if (!staticData) {
          var noteEl = card.querySelector(".ac-stats-note");
          if (noteEl) {
            if (err && err.status === 403) {
              noteEl.textContent = isZh
                ? "请在 GoatCounter 开启公开计数"
                : "Enable public counter in GoatCounter";
            } else {
              noteEl.textContent = isZh
                ? "暂无法连接 GoatCounter"
                : "Stats temporarily unavailable";
            }
          }
          var loadingCols = card.querySelectorAll(".ac-stats-bar-col.is-loading");
          loadingCols.forEach(function (col) {
            col.classList.remove("is-loading");
          });
        }
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initVisitorStats);
  } else {
    initVisitorStats();
  }
})();
