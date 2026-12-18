"use strict";

(() => {
  const form = document.getElementById("loginForm");
  const username = document.getElementById("username");
  const password = document.getElementById("password");
  const toggle = document.getElementById("passwordToggle");
  const submit = form.querySelector("button[type=submit]");
  const caption = document.getElementById("submitText");
  const error = document.getElementById("loginError");
  const notice = document.getElementById("loginNotice");
  const caps = document.getElementById("capsHint");
  const panel = document.getElementById("sessionPanel");
  const retry = document.getElementById("retryConsole");
  const exit = document.getElementById("exitConsole");
  const sessionKey = "rigpilot_token";
  const messageKey = "rigpilot_login_notice";
  const messages = {
    signedOut: "你已安全退出。",
    expired: "登录已失效，请重新登录。",
    changed: "密码已修改，请使用新密码登录。",
    unconfirmed: "已在本机退出，服务器注销未确认。",
    pending: "登录已失效。若刚修改密码，请使用新密码登录。",
  };
  let pending = false;
  let leaving = false;

  function reveal(show) {
    password.type = show ? "text" : "password";
    toggle.setAttribute("aria-pressed", String(show));
    toggle.setAttribute("aria-label", show ? "隐藏密码" : "显示密码");
  }

  toggle.addEventListener("click", () => {
    reveal(password.type === "password");
    password.focus({preventScroll:true});
  });
  for (const type of ["keydown", "keyup"]) {
    password.addEventListener(type, e => {
      caps.hidden = !e.getModifierState?.("CapsLock");
    });
  }
  password.addEventListener("blur", () => { caps.hidden = true; });

  function busy(value, text = "登录") {
    pending = value;
    submit.disabled = toggle.disabled = username.readOnly = password.readOnly = value;
    form.setAttribute("aria-busy", String(value));
    caption.textContent = text;
  }

  async function request(path, options = {}, timeout = 20000) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(path, {
        ...options, mode: "same-origin", credentials: "same-origin",
        cache: "no-store", redirect: "error", signal: controller.signal,
      });
      if (!response.ok) throw Object.assign(new Error("Request failed"), {status:response.status});
      return await response.text();
    } finally {
      window.clearTimeout(timer);
    }
  }

  function showSessionPanel() {
    const entry = document.querySelector(".entry");
    if (entry) entry.hidden = true;
    document.getElementById("appView")?.classList.add("hidden");
    panel.hidden = false;
  }

  window.rigpilotRecovery = () => {
    if (leaving) return;
    showSessionPanel();
    retry.focus();
  };
  retry.addEventListener("click", () => {
    if (!leaving) location.reload();
  });
  exit.addEventListener("click", () => {
    void window.rigpilotLeaveSession("signedOut", sessionStorage.getItem(sessionKey));
  });

  window.rigpilotLeaveSession = async (code, token) => {
    if (leaving) return;
    const saved = sessionStorage.getItem(sessionKey);
    if (saved && saved !== token) return;
    leaving = true;
    sessionStorage.removeItem(sessionKey);
    retry.disabled = exit.disabled = true;
    document.getElementById("sessionHeading").textContent = "正在退出控制台";
    const status = document.getElementById("sessionMessage");
    status.textContent = "正在确认会话状态…";
    showSessionPanel();
    if (code === "signedOut" && token) {
      // Keep the local session closed even if the server cannot be reached.
      try {
        const result = JSON.parse(await request("/api/auth/logout", {
          method: "POST", headers: {Authorization: "Bearer " + token}, keepalive: true,
        }, 8000));
        if (result?.status !== "ok") code = "unconfirmed";
      } catch (err) {
        if (err.status !== 401) code = "unconfirmed";
      }
    }
    if (sessionStorage.getItem(sessionKey)) return;
    status.textContent = messages[code];
    sessionStorage.setItem(messageKey, code);
    location.replace("/");
  };

  // The session stays in this tab. Only approved same-origin resources are requested.
  async function openConsole(token) {
    const headers = {Authorization: "Bearer " + token};
    const resources = ["index.html","styles.css","pci-identity-data.js","app.js"];
    const [markup, styles, first, second] = await Promise.all(resources.map(file =>
      request("/static/" + file, {headers})
    ));
    const page = new DOMParser().parseFromString(markup, "text/html");
    if (!page.getElementById("appView") || !styles || !first || !second) {
      throw new Error("Incomplete response");
    }
    page.body.querySelectorAll('script:not([type="application/json"])').forEach(tag => tag.remove());
    if (leaving || sessionStorage.getItem(sessionKey) !== token) return;
    document.documentElement.dataset.consoleMounted = "1";
    const style = document.createElement("style");
    style.textContent = styles;
    document.head.append(style);
    document.getElementById("signInStyle").remove();
    document.title = page.title;
    document.body.replaceChildren(panel, ...Array.from(page.body.childNodes));
    // The response CSP pins both trusted scripts to the server's exact file digests.
    for (const code of [first, second]) {
      const script = document.createElement("script");
      script.textContent = code.replace(/\r\n?/g, "\n");
      document.body.append(script);
      script.remove();
    }
    if (document.documentElement.dataset.consoleReady !== "1") {
      throw new Error("Console did not start");
    }
  }

  async function signIn(saved = "") {
    if (pending) return;
    notice.textContent = error.textContent = "";
    reveal(false);
    caps.hidden = true;
    busy(true, saved ? "正在验证会话…" : "正在登录…");
    let token = saved;
    try {
      if (!token) {
        const result = JSON.parse(await request("/api/auth/login", {
          method:"POST", headers:{"Content-Type":"application/json"},
          body:JSON.stringify({username:username.value.trim(), password:password.value}),
        }));
        if (typeof result.token !== "string" || !result.token) throw new Error("Invalid response");
        sessionStorage.setItem(sessionKey, result.token);
        token = result.token;
      }
      password.value = "";
      caption.textContent = "正在打开控制台…";
      await openConsole(token);
    } catch (err) {
      password.value = "";
      if (leaving) return;
      if (token && err.status !== 401) {
        window.rigpilotRecovery();
        return;
      }
      if (err.status === 401 || err.status === 403) {
        try { sessionStorage.removeItem(sessionKey); } catch {}
        error.textContent = token ? messages.expired : "用户名或密码错误";
      } else if (err.status === 429) {
        error.textContent = "尝试次数过多，请稍后再试。";
      } else if (err.status === 422) {
        error.textContent = "请检查用户名和密码。";
      } else {
        error.textContent = "暂时无法登录，请稍后重试。";
      }
      busy(false);
      (saved ? username : password).focus({preventScroll:true});
    }
  }

  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!username.value.trim()) {
      error.textContent = "请输入用户名。";
      username.focus();
      return;
    }
    void signIn();
  });
  window.addEventListener("pageshow", event => {
    if (event.persisted) location.reload();
  });
  try {
    const code = sessionStorage.getItem(messageKey);
    sessionStorage.removeItem(messageKey);
    if (Object.hasOwn(messages, code)) {
      (code === "signedOut" ? notice : error).textContent = messages[code];
    }
    const saved = sessionStorage.getItem(sessionKey);
    if (saved) void signIn(saved);
    else busy(false);
  } catch {
    error.textContent = "浏览器无法保存会话，请允许此站点使用会话存储。";
  }
})();
