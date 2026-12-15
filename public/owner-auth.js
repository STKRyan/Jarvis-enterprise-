(() => {
  "use strict";
  const style = document.createElement("style");
  style.textContent = `
    #jarvisAuthBox{position:fixed;top:12px;right:12px;z-index:1000;width:min(360px,calc(100vw - 24px));padding:14px;background:rgba(3,10,20,.97);border:1px solid rgba(104,222,255,.35);border-radius:12px;box-shadow:0 12px 40px #0009;color:#fff;font:12px monospace}
    #jarvisAuthBox h2{font-size:14px;color:#68deff;margin-bottom:8px}
    #jarvisAuthBox p{color:#a9bfd0;line-height:1.5;margin:6px 0}
    #jarvisAuthBox input{display:block;width:100%;margin:7px 0;padding:10px;background:#091827;border:1px solid #29465d;border-radius:6px;color:white}
    #jarvisAuthBox button{padding:9px 11px;margin:5px 4px 0 0;background:#0d2638;border:1px solid #3d8bad;border-radius:6px;color:#dff8ff;cursor:pointer}
    #jarvisAuthBox button.primary{background:#123d54}
    #jarvisAuthBox .status{min-height:30px;overflow-wrap:anywhere}
    #jarvisAuthBox .owner{color:#8dffbe}
    @media(max-width:700px){#jarvisAuthBox{top:8px;right:8px;width:min(340px,calc(100vw - 16px));max-height:48vh;overflow:auto}}
  `;
  document.head.appendChild(style);
  const box = document.createElement("section");
  box.id = "jarvisAuthBox";
  box.innerHTML = `
    <h2>JARVIS ACCOUNT ACCESS</h2>
    <div id="jaIdentity"><p>Sign in or create your account. Owner access is restricted to verified, allowlisted addresses.</p></div>
    <div id="jaFields">
      <input id="jaEmail" type="email" autocomplete="username" placeholder="Email address" maxlength="254">
      <input id="jaPassword" type="password" autocomplete="current-password" placeholder="Password (12+ characters)" maxlength="72">
      <div><button class="primary" id="jaLogin">SIGN IN</button><button id="jaRegister">CREATE ACCOUNT</button></div>
      <div><button id="jaForgot">FORGOT PASSWORD</button></div>
    </div>
    <div id="jaStatus" class="status" role="status" aria-live="polite"></div>
  `;
  document.body.appendChild(box);
  const $ = id => document.getElementById(id);
  const status = message => $("jaStatus").textContent = message;
  const email = () => $("jaEmail").value.trim();
  const password = () => $("jaPassword").value;
  async function request(path, body) {
    const response = await fetch("/api/auth/" + path, {method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    const data = await response.json().catch(()=>({}));
    if (!response.ok) throw new Error(data.error || "Request failed ("+response.status+").");
    return data;
  }
  async function refresh() {
    const response = await fetch("/api/auth/me",{credentials:"same-origin",cache:"no-store"});
    if (!response.ok) return;
    const data = await response.json();
    $("jaFields").hidden = true;
    $("jaIdentity").innerHTML = "";
    const p=document.createElement("p");
    p.textContent=data.user.email+" · "+String(data.user.role||"user").toUpperCase();
    if(data.user.role==="owner") p.className="owner";
    $("jaIdentity").appendChild(p);
    const out=document.createElement("button");out.textContent="SIGN OUT";out.onclick=async()=>{try{await request("logout",{});location.reload()}catch(e){status(e.message)}};
    $("jaIdentity").appendChild(out);
    if(data.user.role==="owner") {
      const panel=document.createElement("section");
      panel.id="jarvisOwnerTradingControls";
      panel.style.cssText="margin-top:10px;padding:10px;border:1px solid rgba(141,255,190,.35);border-radius:8px;background:#071a18";
      panel.innerHTML=`
        <h3 style="font-size:12px;color:#8dffbe;margin-bottom:8px">GLOBAL TRADING AVAILABILITY</h3>
        <label style="display:flex;gap:8px;align-items:center;margin:7px 0"><input id="joMaster" type="checkbox" style="width:auto;margin:0"> Owner master switch</label>
        <label style="display:flex;gap:8px;align-items:center;margin:7px 0"><input id="joBypass" type="checkbox" style="width:auto;margin:0"> Bypass the 100 completed paper-call threshold</label>
        <p id="joStats" style="font-size:11px;color:#a9bfd0;line-height:1.45">Loading persisted control state…</p>
        <input id="joReason" type="text" maxlength="500" value="Owner dashboard control update" aria-label="Reason for trading control change">
        <button class="primary" id="joSave" type="button">SAVE OWNER CONTROLS</button>
        <p style="font-size:10px;color:#e6c98b;line-height:1.4">This controls global availability only. It does not submit orders or bypass account authorization, risk limits, or emergency stops.</p>
      `;
      $("jaIdentity").appendChild(panel);
      const refreshControls=async()=>{
        const response=await fetch("/api/owner/trading-control",{credentials:"same-origin",cache:"no-store"});
        const state=await response.json().catch(()=>({}));
        if(!response.ok) throw new Error(state.error||"Could not load owner controls.");
        $("joMaster").checked=Boolean(state.masterEnabled);
        $("joBypass").checked=Boolean(state.paperThresholdBypass);
        $("joStats").textContent="Availability: "+(state.liveTradingAvailable?"ENABLED":"DISABLED")+" · Qualifying completed paper calls: "+state.completedPaperCalls+"/"+state.requiredPaperCalls+(state.thresholdMet?" · threshold met":" · threshold pending");
      };
      refreshControls().catch(e=>{$("joStats").textContent=e.message});
      $("joSave").onclick=async()=>{
        const save=$("joSave"); save.disabled=true;
        try {
          const response=await fetch("/api/owner/trading-control",{method:"PUT",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({masterEnabled:$("joMaster").checked,paperThresholdBypass:$("joBypass").checked,reason:$("joReason").value.trim()})});
          const state=await response.json().catch(()=>({}));
          if(!response.ok) throw new Error(state.error||"Could not save owner controls.");
          $("joStats").textContent="Availability: "+(state.liveTradingAvailable?"ENABLED":"DISABLED")+" · Qualifying completed paper calls: "+state.completedPaperCalls+"/"+state.requiredPaperCalls+(state.thresholdMet?" · threshold met":" · threshold pending");
          status("Owner trading controls saved. Order execution remains separately gated.");
        } catch(e) { status(e.message); }
        finally { save.disabled=false; }
      };
    }
    status(data.user.role==="owner"?"Owner account authenticated.":"Account authenticated.");
  }
  $("jaLogin").onclick=async()=>{try{if(!email()||!password())throw new Error("Enter your email and password.");await request("login",{email:email(),password:password()});await refresh()}catch(e){status(e.message)}};
  $("jaRegister").onclick=async()=>{try{if(!email()||!password())throw new Error("Enter your email and password.");const d=await request("register",{email:email(),password:password()});status(d.message+" Check your inbox for the verification link.")}catch(e){status(e.message)}};
  $("jaForgot").onclick=async()=>{try{if(!email())throw new Error("Enter the account email first.");const d=await request("forgot-password",{email:email()});status(d.message)}catch(e){status(e.message)}};
  const params=new URLSearchParams(location.search);
  const resetToken=params.get("token");
  if(location.pathname.endsWith("/verify-email")&&resetToken){
    request("verify-email",{token:resetToken}).then(()=>{status("Email verified. You can now sign in.");history.replaceState({}, "", location.pathname)}).catch(e=>status(e.message));
  } else if(location.pathname.endsWith("/reset-password")&&resetToken){
    $("jaFields").innerHTML='<p>Choose a new password for your account.</p><input id="jaNewPassword" type="password" autocomplete="new-password" placeholder="New password (12+ characters)" maxlength="72"><button class="primary" id="jaReset">RESET PASSWORD</button>';
    $("jaReset").onclick=async()=>{try{await request("reset-password",{token:resetToken,newPassword:$("jaNewPassword").value});status("Password updated. You can now sign in.");history.replaceState({}, "", location.pathname)}catch(e){status(e.message)}};
  } else { refresh().catch(()=>{}); }
})();