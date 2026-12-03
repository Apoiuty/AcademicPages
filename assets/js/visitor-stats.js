(function () {
  "use strict";

  var CACHE_TTL_MS = 5 * 60 * 1000;
  var SVG_W = 180;
  var SVG_H = 48;
  var PAD_X = 4;
  var TOP_Y = 7;
  var BASE_Y = 42;

  function formatYMD(date) {
    var y = date.getFullYear();
    var m = String(date.getMonth() + 1).padStart(2, "0");
    var d = String(date.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + d;
  }

  function formatShortDate(ymd) {
    if (!ymd || ymd.length < 10) return ymd || "-";
    return ymd.slice(5, 10);
  }

  function addDays(base, days) {
    var copy = new Date(base.getFullYear(), base.getMonth(), base.getDate());
    copy.setDate(copy.getDate() + days);
    return copy;
  }

  function formatNumber(num) {
    if (typeof num !== "number" || isNaN(num)) return "--";
    if (num >= 100000) {
      return (num / 1000).toFixed(1).replace(/\.0$/, "") + "k";
    }
    return num.toLocaleString("en-US");
  }

  function parseCount(raw) {
    if (typeof raw === "number") return raw;
    if (!raw) return 0;
    var digits = String(raw).replace(/[^0-9]/g, "");
    return digits ? parseInt(digits, 10) : 0;
  }

  function fetchGoatCounterCount(gcCode, startYMD, endYMD) {
    var baseUrl =
      "https://" + encodeURIComponent(gcCode) + ".goatcounter.com/counter/TOTAL.json";
    var params = [];
    if (startYMD) params.push("start=" + encodeURIComponent(startYMD));
    if (endYMD) params.push("end=" + encodeURIComponent(endYMD));
    var url = params.length ? baseUrl + "?" + params.join("&") : baseUrl;

    return fetch(url, { mode: "cors", credentials: "omit" }).then(function (resp) {
      if (resp.status === 404) return 0;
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

  function fetchLiveStats(gcCode, recentDays) {
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var tomorrowYMD = formatYMD(addDays(today, 1));
    var start30YMD = formatYMD(addDays(today, -29));
    var daysCount = Math.max(2, Math.min(14, recentDays || 7));

    var dayQueries = [];
    for (var offset = daysCount - 1; offset >= 0; offset--) {
      var dStart = addDays(today, -offset);
      var dEnd = addDays(dStart, 1);
      var ymd = formatYMD(dStart);
      dayQueries.push({
        date: ymd,
        short_date: formatShortDate(ymd),
        promise: fetchGoatCounterCount(gcCode, ymd, formatYMD(dEnd))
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
      var daily = results[3];
      var todayViews = daily.length ? daily[daily.length - 1].views : 0;
      var last7 = needSeparate7d
        ? results[2]
        : daily.slice(-7).reduce(function (acc, item) {
            return acc + item.views;
          }, 0);

      return {
        source: "live",
        today: todayViews,
        last_7_days: last7,
        last_30_days: results[1],
        total: results[0],
        daily: daily,
        updated_at: new Date().toISOString()
      };
    });
  }

  /**
   * Build monotone-clamped cubic Bezier SVG paths so curves stay smooth without overshooting.
   * @param {Array<{x: number, y: number}>} pts
   * @returns {{line: string, area: string}}
   */
  function buildSparklinePaths(pts) {
    if (!pts.length) {
      return {
        line: "M0," + BASE_Y + " L" + SVG_W + "," + BASE_Y,
        area:
          "M0," +
          BASE_Y +
          " L" +
          SVG_W +
          "," +
          BASE_Y +
          " L" +
          SVG_W +
          "," +
          SVG_H +
          " L0," +
          SVG_H +
          " Z"
      };
    }

    if (pts.length === 1) {
      var p = pts[0];
      return {
        line: "M0," + p.y + " L" + SVG_W + "," + p.y,
        area:
          "M0," +
          p.y +
          " L" +
          SVG_W +
          "," +
          p.y +
          " L" +
          SVG_W +
          "," +
          SVG_H +
          " L0," +
          SVG_H +
          " Z"
      };
    }

    var d = "M" + pts[0].x.toFixed(1) + "," + pts[0].y.toFixed(1);
    for (var i = 0; i < pts.length - 1; i++) {
      var p0 = pts[i];
      var p1 = pts[i + 1];
      var midX = ((p0.x + p1.x) / 2).toFixed(1);
      d +=
        " C" +
        midX +
        "," +
        p0.y.toFixed(1) +
        " " +
        midX +
        "," +
        p1.y.toFixed(1) +
        " " +
        p1.x.toFixed(1) +
        "," +
        p1.y.toFixed(1);
    }

    var first = pts[0];
    var last = pts[pts.length - 1];
    var area =
      d +
      " L" +
      last.x.toFixed(1) +
      "," +
      SVG_H +
      " L" +
      first.x.toFixed(1) +
      "," +
      SVG_H +
      " Z";

    return { line: d, area: area };
  }

  function renderSparkline(card, dailyList, lang) {
    var box = card.querySelector("#ac-stats-sparkline-box");
    var lineEl = card.querySelector("#ac-stats-line-path");
    var areaEl = card.querySelector("#ac-stats-area-path");
    var guideEl = card.querySelector("#ac-stats-hover-guide");
    var dotEl = card.querySelector("#ac-stats-active-dot");
    var readoutEl = card.querySelector("#ac-stats-readout");
    var axisStartEl = card.querySelector("#ac-stats-axis-start");
    var isZh = lang === "zh";

    if (!box || !lineEl || !areaEl || !dailyList.length) return;

    var maxViews = dailyList.reduce(function (mx, item) {
      return Math.max(mx, item.views || 0);
    }, 0);
    var sumViews = dailyList.reduce(function (sum, item) {
      return sum + (item.views || 0);
    }, 0);
    var avgViews = Math.round(sumViews / dailyList.length);
    var defaultReadout = isZh
      ? "日均 " + formatNumber(avgViews)
      : "Avg " + formatNumber(avgViews) + "/d";

    if (readoutEl) {
      readoutEl.textContent = defaultReadout;
      readoutEl.classList.remove("is-active");
    }

    if (axisStartEl) {
      axisStartEl.textContent =
        dailyList[0].short_date || formatShortDate(dailyList[0].date);
    }

    var spanX = SVG_W - PAD_X * 2;
    var spanY = BASE_Y - TOP_Y;
    var pts = dailyList.map(function (item, idx) {
      var t = dailyList.length > 1 ? idx / (dailyList.length - 1) : 1;
      var x = PAD_X + t * spanX;
      var ratio = maxViews > 0 ? (item.views || 0) / maxViews : 0;
      var y = BASE_Y - ratio * spanY;
      return {
        x: x,
        y: y,
        xPct: (x / SVG_W) * 100,
        yPct: (y / SVG_H) * 100,
        label: item.short_date || formatShortDate(item.date),
        views: item.views || 0
      };
    });

    var paths = buildSparklinePaths(pts);
    lineEl.setAttribute("d", paths.line);
    areaEl.setAttribute("d", paths.area);

    function highlightPoint(idx, showReadout) {
      var pt = pts[idx];
      if (!pt) return;
      if (dotEl) {
        dotEl.style.left = pt.xPct.toFixed(2) + "%";
        dotEl.style.top = pt.yPct.toFixed(2) + "%";
        dotEl.classList.add("is-visible");
      }
      if (guideEl) {
        guideEl.style.left = pt.xPct.toFixed(2) + "%";
        if (showReadout) {
          guideEl.classList.add("is-visible");
        } else {
          guideEl.classList.remove("is-visible");
        }
      }
      if (readoutEl) {
        if (showReadout) {
          readoutEl.textContent = pt.label + " · " + formatNumber(pt.views);
          readoutEl.classList.add("is-active");
        } else {
          readoutEl.textContent = defaultReadout;
          readoutEl.classList.remove("is-active");
        }
      }
    }

    highlightPoint(pts.length - 1, false);

    box.onmousemove = function (evt) {
      var rect = box.getBoundingClientRect();
      if (!rect.width) return;
      var rel = Math.max(0, Math.min(1, (evt.clientX - rect.left) / rect.width));
      var idx = Math.round(rel * (pts.length - 1));
      highlightPoint(idx, true);
    };
    box.onmouseleave = function () {
      highlightPoint(pts.length - 1, false);
    };
  }

  function renderStatsCard(card, data, recentDays, lang) {
    if (!data) return;

    var elToday = card.querySelector("#ac-stat-today");
    var el7d = card.querySelector("#ac-stat-7d");
    var el30d = card.querySelector("#ac-stat-30d");
    var elTotal = card.querySelector("#ac-stat-total");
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
    if (dailyList.length > 0) {
      renderSparkline(card, dailyList, lang);
    }
  }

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

    var cacheKey = "ac_gc_stats_v2_" + gcCode + "_" + recentDays;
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
      // Ignore storage errors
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
        if (!staticData) {
          var msgEl = card.querySelector("#ac-stats-status-msg");
          if (msgEl) {
            msgEl.hidden = false;
            msgEl.textContent =
              err && err.status === 403
                ? isZh
                  ? "请在 GoatCounter 开启公开计数"
                  : "Enable public counter"
                : isZh
                  ? "统计服务暂不可达"
                  : "Stats unavailable";
          }
        }
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initVisitorStats);
  } else {
    initVisitorStats();
  }
})();
