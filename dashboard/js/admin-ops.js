/*
 *  URF dashboard: the admin page. It logs in over the dashboard's WebSocket
 *  with the [Admin] Password from urfd.ini and sends the admin socket's
 *  commands the same way; the login is a token kept for this browser tab.
 */
(function () {
'use strict';

var URF = window.URF, h = URF.h;
var q = function (id) { return document.getElementById(id); };
var TOKEN_KEY = 'urf-admin-token';
var mounted = false, refreshTimer = null;

// urfd's answer when the login is missing or ran out
function authLost(resp) { return resp.code === 'auth'; }

function getToken() { try { return sessionStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } }
function setToken(t) { try { if (t) sessionStorage.setItem(TOKEN_KEY, t); else sessionStorage.removeItem(TOKEN_KEY); } catch (e) {} }

// everything shown here may come from outside (hotspot config, node info,
// host names), so it goes into the page escaped
var esc = h;
// a value as a quoted JavaScript argument inside an onclick="..." attribute
function jsArg(v) { return esc(JSON.stringify(String(v === undefined || v === null ? '' : v))); }

// a command for urfd; a login that ran out shows the login again
function adminPost(cmd, args, callback) {
    const confirmed=confirmNativeAction(cmd,args||{});
    if(cmd==='mmdvm_user_add')setVal('mmdvm-user-pw','');
    if(cmd==='svxs_user_add')setVal('svxs-password','');
    if(!confirmed)return;
    const sessionEpoch=opEpoch;
    URF.request(cmd, args).then(function (resp) {
        if(sessionEpoch!==opEpoch)return;
        if (authLost(resp)) { setToken(''); showLogin(); return; }
        if (callback) callback(resp);
    },function(){
        if(sessionEpoch===opEpoch && callback)callback({status:'error',message:'Connection interrupted. Refresh to check the result before retrying.'});
    });
}

// a command of a plugin: {"cmd": "plugin", "name": ..., "command": ..., args}
function pluginPost(name, command, args, callback) {
    var a = Object.assign({}, args || {});
    delete a.cmd; delete a.token; delete a.id; delete a.name; delete a.command;
    a.name = name; a.command = command;
    adminPost('plugin', a, callback);
}

// the plugins of urfd by their protocol name in lower case, from the status
var pluginNames = Object.create(null);
function pluginProtoName(p) { return pluginNames[p]; }

function display(id, on) { var e = q(id); if (e) e.style.display = on ? '' : 'none'; }
function val(id) { var e = q(id); return e ? e.value : ''; }
function setVal(id, v) { var e = q(id); if (e) e.value = v; }
function tbody(id) { var e = q(id); if (e) e.innerHTML = ''; return e; }
function append(e, html) { if (e) e.insertAdjacentHTML('beforeend', html); }

// a select's options, keeping what was chosen
function fillSelect(id, items) {
    var s = q(id); if (!s) return;
    var cur = s.value;
    s.innerHTML = items.map(function (it) { return '<option value="' + esc(it[0]) + '">' + esc(it[1]) + '</option>'; }).join('');
    if (cur && items.some(function (it) { return String(it[0]) === cur; })) s.value = cur;
}

var gpsRev = '', gpsBusy = false, gpsDirty = false, gpsEpoch = 0;
var gpsLabels=['','current module','mode','','via'];
// Pictograms are illustrative; APRS clients render these standard symbol pairs.
const gpsIcons=[
    ['/-','House','M2 11L12 3l10 8M5 10v11h5v-7h4v7h5V10'],
    ['/n','Network node','M22 12a10 10 0 1 1-20 0a10 10 0 1 1 20 0M18 12a6 6 0 1 1-12 0a6 6 0 1 1 12 0M13 12a1 1 0 1 1-2 0a1 1 0 1 1 2 0'],
    ['/[','Person','M16 5a2 2 0 1 1-4 0a2 2 0 1 1 4 0M5 12l3-4 5 1 3 4h4M13 9l-3 6 5 2 1 5M10 15l-3 5H3'],
    ['/>','Car','M3 17v-5l2-2 2-5h10l2 5 2 2v5H3ZM5 10h14M6 14h2m8 0h2M5 17v3h2v-3m10 0v3h2v-3'],
    ['/b','Bicycle','M9 16a4 4 0 1 1-8 0a4 4 0 1 1 8 0M23 16a4 4 0 1 1-8 0a4 4 0 1 1 8 0M5 16l4-8h7l-5 8H5M11 16L8 6H6M19 16L15 4h3'],
    ['/<','Motorcycle','M9 16a4 4 0 1 1-8 0a4 4 0 1 1 8 0M23 16a4 4 0 1 1-8 0a4 4 0 1 1 8 0M19 16L15 5h-3M5 16l6-7h5l-5 7H5M2 9h5l4 7M16 8h3']
];
function symbolBoxes(){return Array.from(document.querySelectorAll('#gps-settings input[name=gps-symbol]'));}
function symbolChoice(){const x=symbolBoxes().find(e=>e.checked);return x ? x.value : '';}
function iconPicker(){
    const group=document.createElement('fieldset'),legend=document.createElement('legend'),grid=document.createElement('div'),hint=document.createElement('div'),current=document.createElement('strong');
    group.style.cssText='min-width:0;flex:1 0 100%;padding:0;margin:.35rem 0;border:none';
    legend.textContent='APRS map icon';legend.style.cssText='padding:0;font-weight:600';
    grid.style.cssText='display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,8rem),1fr));gap:.45rem;margin:.45rem 0';
    gpsIcons.forEach(([code,name,path])=>{
        const tile=document.createElement('label'),radio=document.createElement('input');
        tile.style.cssText='display:flex;gap:.4rem;align-items:center;padding:.45rem;min-height:44px;cursor:pointer;border:1px solid var(--rule);border-radius:5px;color:var(--ink);line-height:1.25';
        tile.title=name+' ('+code+')';radio.type='radio';radio.name='gps-symbol';radio.value=code;radio.disabled=true;radio.style.cssText='margin:0;flex:none';
        const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),shape=document.createElementNS(ns,'path');
        svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');svg.style.cssText='width:22px;height:22px;flex:none';
        shape.setAttribute('d',path);shape.setAttribute('fill','none');shape.setAttribute('stroke','currentColor');shape.setAttribute('stroke-width','1.8');shape.setAttribute('stroke-linejoin','round');shape.setAttribute('stroke-linecap','round');svg.append(shape);
        tile.append(radio,svg,document.createTextNode(name));grid.append(tile);
    });
    current.id='gps-symbol-current';current.setAttribute('aria-live','polite');hint.className='hint';
    hint.append(current,document.createTextNode(' · One icon for all station reports. Map artwork varies by app. Saving does not send a position.'));
    group.append(legend,grid,hint);return group;
}
function gpsBoxes() {return Array.from(document.querySelectorAll('#gps-settings input[data-label-bit]'));}
var gpsSources=['YSF','DSTAR','M17','DMR'];
var gpsNames=['YSF','D-Star','M17','DMR'];
function sourceBoxes(){return Array.from(document.querySelectorAll('#gps-settings input[data-gps-source]'));}
function sourceMask(){return sourceBoxes().map(function(e){return e.checked?'1':'0';}).join('');}
function gpsMask() {return gpsBoxes().map(function(e){return e.checked?'1':'0';}).join('');}
// YSF DG-ID visits. Keep this form independent of the periodic status refresh.
var yrPoll = null, yrSession = 0;
function stopReturnMonitor() {
    ++yrSession; clearTimeout(yrPoll); yrPoll=null;
    if(q('yr-live')) q('yr-live').replaceChildren();
}
function startReturnMonitor(names) {
    stopReturnMonitor();
    var session=yrSession, box=q('yr-live');
    if(!box) return;
    var labels={off:'Rule off',ready:'Awaiting DG-ID',counting:'Returning in',transmitting:'Transmitting',waiting:'Waiting for quiet',excluded:'Excluded',unlinked:'Unlinked'};
    function name(m) {return m ? esc(m+(names[m]?' · '+names[m]:'')) : '—';}
    function timer(n) {
        var two=function(v){return String(v).padStart(2,'0');};
        return (n>=3600?Math.floor(n/3600)+':':'')+two(Math.floor(n/60)%60)+':'+two(n%60);
    }
    function time(t){return new Date(t*1000).toLocaleTimeString('en-GB',{hour12:false});}
    function active(x){return ['transmitting','waiting','counting'].includes(x.state);}
    function render(d){
        var links=d.links.slice().sort(function(a,b){return Number(active(b))-Number(active(a)) || a.call.localeCompare(b.call);});
        var count=links.filter(active).length;
        var head='<div class="yr-top"><strong>Live YSF links</strong><span>'+links.length+' connected · '+count+' timed</span><span class="hint">Updated '+time(Date.now()/1000)+'</span></div>';
        var rows=links.map(function(x){
            var state=esc(labels[x.state]||'Unknown');
            if(x.state==='counting')state+=' <b>'+timer(x.left)+'</b>';
            if(x.tx && x.state!=='transmitting')state='TX · '+state;
            return '<div class="yr-row"><strong>'+esc(x.call)+'</strong><span>'+name(x.module)+(x.to?' → '+name(x.to):'')+'</span><span'+(active(x)?' class="yr-focus"':'')+'>'+state+'</span></div>';
        }).join('');
        var changes=d.recent.map(function(e){
            return '<div class="yr-row"><span>'+time(e.time)+'</span><span><b>'+esc(e.call)+'</b> · '+(e.kind==='returned'?'Returned':'Selected')+'</span><span>'+name(e.from)+' → '+name(e.to)+'</span></div>';
        }).join('');
        var y=box.querySelector('.yr-window'), scroll=y?y.scrollTop:0;
        var z=box.querySelector('.yr-events'), historyScroll=z?z.scrollTop:0;
        box.innerHTML=head+'<div class="yr-window">'+(rows||'No connected YSF gateways.')+'</div><strong>Recent DG-ID changes &amp; returns</strong><div class="yr-events">'+(changes||'<span class="hint">No changes recorded since startup.</span>')+'</div>';
        box.querySelector('.yr-window').scrollTop=scroll;
        box.querySelector('.yr-events').scrollTop=historyScroll;
    }
    function unavailable(){box.textContent='Live status unavailable · retrying…';}
    async function tick(){
        if(!mounted || yrSession!==session) return;
        if(document.hidden||q('sec-return')?.classList.contains('ops-away')){box.textContent='Status paused while hidden';yrPoll=setTimeout(tick,2500);return;}
        var watchdog=setTimeout(function(){if(yrSession===session)unavailable();},6500);
        try {
            var result=await URF.request('ysf_return_status',{});
            if(!mounted || yrSession!==session) return;
            if(authLost(result)){setToken('');showLogin();return;}
            if(result.status==='ok')render(result);else unavailable();
        }catch(e){if(yrSession===session)unavailable();}
        finally {clearTimeout(watchdog);if(mounted&&yrSession===session)yrPoll=setTimeout(tick,2500);}
    }
    box.textContent='Reading live links…';tick();
}
var fmEpoch=0, fmTimer=null;
function clearFm(){
    ++fmEpoch; clearTimeout(fmTimer); fmTimer=null;
    var form=q('fm-form'); if(!form)return;
    form.reset(); form.onsubmit=null; q('fm-fields').disabled=true;
    q('fm-live').textContent=''; q('fm-msg').textContent='';
}
function readFm(){
    clearFm();
    var e=fmEpoch, form=q('fm-form'), msg=q('fm-msg'), live=q('fm-live'), fields=q('fm-fields');
    var on=q('fm-on'), ms=q('fm-ms'), save=q('fm-save'), rev=null, serial=0;
    function valid(){return e===fmEpoch && mounted;}
    function show(r){
        live.textContent=(r.enabled?'Enabled · '+r.ms+' ms':'Off')+'  ·  '+r.queued+' packets queued  ·  '+r.delayed+' delayed calls  ·  '+r.cancelled+' cancelled'+(r.lastMs?'  ·  Last hold: '+r.lastMs+' ms':'');
    }
    async function request(cmd,params,refresh){
        var n=++serial, timer;
        try {
            var r=await Promise.race([URF.request(cmd,params),new Promise(function(_,reject){timer=setTimeout(reject,6000);})]);
            if(!valid() || n!==serial)return;
            if(authLost(r)){setToken('');showLogin();return;}
            if(r.status!=='ok'){
                msg.textContent=r.message||'Settings unavailable. Reload to retry.';
                if(!refresh && r.code!=='stale' && rev!==null)fields.disabled=false;
                if(r.code==='stale')save.disabled=true;
                return;
            }
            show(r);
            if(refresh){
                if(rev!==r.rev){msg.textContent='Settings changed elsewhere. Reload before saving.';save.disabled=true;}
                return;
            }
            on.checked=r.enabled;ms.value=r.ms;rev=r.rev;
            fields.disabled=false;save.disabled=false;
            msg.textContent=cmd==='fm_save'?'Saved for the next call.':'';
        } catch(err){
            if(valid()&&n===serial){live.textContent='Status unavailable.';if(!refresh)msg.textContent='Reload to check saved settings.';}
        } finally {
            clearTimeout(timer);
            if(valid()&&n===serial&&rev!==null)fmTimer=setTimeout(poll,2500);
        }
    }
    function poll(){
        if(!valid())return;
        if(document.hidden||q('sec-fm')?.classList.contains('ops-away')){fmTimer=setTimeout(poll,2500);return;}
        request('fm_get',{},true);
    }
    q('fm-reload').onclick=readFm;
    form.onsubmit=function(event){
        event.preventDefault(); if(rev===null||fields.disabled||save.disabled)return;
        var delay=Number(ms.value);
        if(!Number.isInteger(delay)||delay<20||delay>500){msg.textContent='Enter a whole number from 20 to 500 ms.';return;}
        clearTimeout(fmTimer);fields.disabled=true;msg.textContent='Saving…';
        request('fm_save',{rev:rev,enabled:on.checked,ms:delay},false);
    };
    msg.textContent='Loading…';request('fm_get',{},false);
}

var yrEpoch = 0;
function clearReturns() {
    stopReturnMonitor();
    ++yrEpoch;
    if (q('yr-exclude')) {q('yr-exclude').value='';q('yr-exclude').disabled=true;}
    if (q('yr-list')) { q('yr-list').replaceChildren(); q('yr-list').inert=false; }
    if (q('yr-reload')) q('yr-reload').disabled=false;
    if (q('yr-msg')) q('yr-msg').textContent = '';
    if (q('yr-save')) q('yr-save').disabled = true;
    if (q('yr-form')) q('yr-form').onsubmit = null;
}
function readReturns() {
    clearReturns();
    var epoch = yrEpoch;
    q('yr-msg').textContent = 'Loading…';
    q('yr-reload').onclick = readReturns;
    adminPost('ysf_return_get', {}, function (resp) {
        if (mounted && epoch === yrEpoch) drawReturns(resp, false);
    });
}
function drawReturns(resp, saved) {
    var msg = q('yr-msg'), save = q('yr-save'), reload = q('yr-reload');
    reload.disabled = false;
    if (resp.status !== 'ok' || !resp.modules) {
        msg.textContent = resp.message || 'Return settings unavailable.';
        save.disabled = true;
        return;
    }
    startReturnMonitor(resp.modules);
    var modules = Object.keys(resp.modules).filter(function(m){return /^[A-Z]$/.test(m);}).sort();
    var exceptions=q('yr-exclude');
    exceptions.value=resp.exclude.join(', '); exceptions.disabled=false;
    function label(m) {return esc(m + (resp.modules[m] ? ' · ' + resp.modules[m] : ''));}
    function draw(m) {
        var r = resp.rules[m], id = m.charCodeAt(0)-55;
        var choices = modules.filter(function(n){return n !== m;}).map(function(n){
            return '<option value="'+n+'"'+(r.to===n?' selected':'')+'>'+label(n)+'</option>';
        }).join('');
        return '<fieldset id="yr-'+m+'" style="min-width:0;margin:0;padding:.8rem;border:1px solid var(--rule);border-radius:6px;background:var(--panel-raised)">'+
            '<legend style="padding:0 .4rem;overflow-wrap:anywhere"><strong>'+label(m)+'</strong> · DG-ID '+(m==='A'?'00 / ':'')+id+'</legend>'+
            '<div style="display:flex;align-items:center;flex-wrap:wrap;gap:.7rem 1rem">'+
            '<label style="display:flex;gap:.45rem;align-items:center;min-height:2.6rem"><input type="checkbox" role="switch" id="yr-on-'+m+'"'+(r.enabled?' checked':'')+'> Auto-return</label>'+
            '<label style="display:grid;gap:.25rem;flex:2 1 10rem;min-width:0">Return to<select class="field" style="width:100%;min-width:0" id="yr-to-'+m+'">'+choices+'</select></label>'+
            '<label style="display:grid;gap:.25rem;flex:1 1 8rem;min-width:0">Idle minutes<input class="field" style="width:100%;min-width:0" type="number" inputmode="numeric" min="1" max="1440" step="1" required id="yr-min-'+m+'" value="'+Number(r.minutes)+'"></label></div>'+
            '</fieldset>';
    }
    q('yr-list').innerHTML = modules.map(draw).join('');
    msg.textContent = saved ? 'Saved. Changed rules apply on the next DG-ID transmission.' : '';
    save.disabled = false;
    q('yr-form').onsubmit = function(event) {
        event.preventDefault(); if(save.disabled) return;
        var rules = {}, exclude = exceptions.value.toUpperCase().split(/[\s,;]+/).filter(Boolean);
        if (exclude.length>64 || new Set(exclude).size!==exclude.length || exclude.some(function(x){return !/^[A-Z0-9]{3,8}$/.test(x);})) {
            msg.textContent='Enter up to 64 unique gateway callsigns, 3–8 letters or digits each.';
            exceptions.focus(); return;
        }
        exclude.sort();
        for(var m of modules) {
            var enabled = q('yr-on-'+m).checked;
            rules[m]={enabled:enabled,minutes:q('yr-min-'+m).valueAsNumber,to:q('yr-to-'+m).value};
        }
        var epoch=++yrEpoch;
        save.disabled = reload.disabled = true; msg.textContent='Saving…';
        q('yr-list').inert = true; exceptions.disabled=true;
        adminPost('ysf_return_save',{rev:resp.rev,rules:rules,exclude:exclude},function(result){
            if(!mounted || yrEpoch!==epoch) return;
            reload.disabled = false; q('yr-list').inert = false; exceptions.disabled=false;
            if(result.status==='ok') drawReturns(result,true);
            else {msg.textContent=result.message || 'Save failed. Reload to check settings.';save.disabled=result.code==='stale';}
        });
    };
}
var loginRevision='', loginBusy=false, loginDirty=false, loginEpoch=0;
function moduleBoxes(){return Array.from(document.querySelectorAll('#gps-modules [data-gps-module]'));}
function selectedModules(){return moduleBoxes().filter(e=>e.checked).map(e=>e.value).join('');}
function gpsModuleList(r){
    const area=q('gps-modules');area.replaceChildren();
    const title=document.createElement('legend');title.textContent='GPS / APRS by module';area.append(title);
    const grid=document.createElement('div');grid.style.cssText='display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr));gap:.5rem';area.append(grid);
    Object.keys(r.modules).filter(m=>/^[A-Z]$/.test(m)).sort().forEach(m=>{
        const label=document.createElement('label'),box=document.createElement('input'),detail=document.createElement('span'),name=document.createElement('strong'),count=document.createElement('small');
        label.style.cssText='display:flex;gap:.6rem;align-items:center;min-height:48px;cursor:pointer;border:1px solid var(--rule);border-radius:8px;padding:.45rem .65rem;overflow-wrap:anywhere';
        box.type='checkbox';box.dataset.gpsModule=m;box.id='gps-module-'+m;box.value=m;box.checked=r.enabled_modules.includes(m);
        box.style.cssText='flex:none;width:20px;height:20px';name.textContent='Module '+m+(r.modules[m]?' · '+r.modules[m]:'');
        count.id='gps-mod-count-'+m;count.style.display='block';count.className='hint';count.textContent=r.online?(((r.by_module||{})[m]||0)+' eligible since restart'):'Monitor offline';
        detail.append(name,count);label.append(box,detail);grid.append(label);
    });
    const hint=document.createElement('div');hint.className='hint';hint.textContent='Live publishes fresh positions from all stations on checked modules. Monitor is private. Previews use the first checked module.';area.append(hint);
}
function gpsLoginState(r){
    loginRevision=r.login_rev;loginDirty=false;
    setVal('gps-gateway',r.gateway);setVal('gps-passcode','');
    q('gps-passcode').placeholder=r.has_code?'Blank keeps the saved code':'Enter APRS-IS passcode';
    q('gps-login-status').textContent=r.has_code?'Passcode saved':'No saved passcode';
    q('gps-login-fields').disabled=!loginRevision;
}
function setupGpsLogin(){
    const settings=q('gps-settings'),form=document.createElement('form');form.autocomplete='off';form.id='gps-login';
    form.innerHTML=`<fieldset id="gps-login-fields" disabled style="margin:.8rem 0;padding:.8rem;min-width:0;border:1px solid var(--rule);border-radius:10px"><legend>APRS-IS login</legend>
    <div style="display:flex;gap:.75rem;align-items:end;flex-wrap:wrap"><label style="flex:1 1 10rem;min-width:0">Login callsign<input class="field" type="text" id="gps-gateway" autocapitalize="characters" autocomplete="off" spellcheck="false" maxlength="9" required style="width:100%;box-sizing:border-box;min-height:44px"></label>
    <label style="flex:1 1 15rem;min-width:0">Passcode<input class="field" id="gps-passcode" type="password" inputmode="numeric" autocomplete="new-password" maxlength="5" pattern="[0-9]{1,5}" style="width:100%;box-sizing:border-box;min-height:44px"></label>
    <button type="submit" class="btn" id="gps-login-save">Save login</button></div><div id="gps-login-status" role="status" style="margin-top:.5rem"></div>
    <div class="hint">The login identifies the gateway, not the transmitting station. Change the login in Monitor or Off. Use Live to publish.</div></fieldset>`;
    settings.before(form);
    form.oninput=()=>{loginDirty=true;};
    form.onsubmit=async function(ev){
        ev.preventDefault();ev.stopPropagation();
        if(!loginRevision||loginBusy||gpsBusy)return;
        const epoch=++loginEpoch,fields=q('gps-login-fields'),msg=q('gps-login-status');
        const args={gateway:val('gps-gateway').trim().toUpperCase(),passcode:val('gps-passcode'),login_rev:loginRevision};
        setVal('gps-passcode','');loginBusy=true;fields.disabled=true;gpsLocks();msg.textContent='Saving login…';
        var timer;
        try{
            const req=URF.request('aprs_login_save',args);
            const res=await Promise.race([req,new Promise((_,reject)=>{timer=setTimeout(reject,6500);})]);
            if(!mounted||epoch!==loginEpoch)return;
            if(authLost(res)){setToken('');showLogin();return;}
            if(res.status==='ok')gpsLoginState(res);else msg.textContent=res.message||'Login not saved.';
        }catch(e){if(epoch===loginEpoch)msg.textContent='Refresh to check whether the login was saved.';}
        finally{args.passcode='';clearTimeout(timer);if(epoch===loginEpoch){loginBusy=false;fields.disabled=!loginRevision;gpsLocks();}}
    };
    const modules=document.createElement('fieldset');modules.id='gps-modules';modules.style.cssText='flex:1 0 100%;box-sizing:border-box;min-width:0;max-width:100%;margin:0;padding:.7rem;border:1px solid var(--rule);border-radius:10px';
    settings.firstElementChild.after(modules);
}
var gpsPoll=0,gpsCurrent='off';
function clearGps() {
    clearTimeout(gpsPoll);gpsCurrent='off';
    if(q('gps-actions'))q('gps-actions').hidden=true;
    ++loginEpoch;loginBusy=loginDirty=false;loginRevision='';
    if(q('gps-login-fields')){q('gps-login-fields').disabled=true;setVal('gps-gateway','');setVal('gps-passcode','');q('gps-login-status').textContent='';q('gps-modules').replaceChildren();}
    gpsBoxes().concat(sourceBoxes(),symbolBoxes()).forEach(function(e){e.checked=false;});
    gpsNames.forEach(function(_,i){if(q('gps-hit-'+i))q('gps-hit-'+i).textContent='';});
    gpsLabels[0]='';gpsLabels[3]='';
    gpsEpoch++; gpsRev = ''; gpsBusy = gpsDirty = false;
    setVal('gps-mode', 'monitor');setVal('gps-description','');setVal('gps-info','');
    ['gps-state','gps-stats','gps-feedback'].forEach(function(id){ if(q(id)) q(id).textContent = ''; });
    gpsLocks();
}
function gpsParts() {
    return ['gps-description','gps-info'].map(function(id){return val(id).replace(/^ +| +$/g,'');});
}
function gpsLocks() {
    var parts=gpsParts(), mask=gpsMask(), message='';
    const icon=gpsIcons.find(i=>i[0]===symbolChoice());
    symbolBoxes().forEach(e=>{
        e.disabled=!gpsRev||gpsBusy;
        e.parentNode.style.boxShadow=e.checked?'inset 0 0 0 2px var(--ink)':'none';
        e.parentNode.style.fontWeight=e.checked?'700':'400';
    });
    if(q('gps-symbol-current'))q('gps-symbol-current').textContent=icon&&gpsRev?icon[1]+' ('+icon[0]+')':'';
    if(!icon && gpsRev)message='Choose a map icon.';
    var baseMax=0;
    var comments=gpsNames.map(function(name,i){
        var label=[gpsLabels[0],selectedModules()[0]||'A',name,i===0?gpsLabels[3]:''].filter(function(v,k){return v && mask[k]==='1';}).join(' ');
        var text=parts.concat(label).filter(Boolean).join(' - '), row=q('gps-line-'+i);
        baseMax=Math.max(baseMax,text.length);
        if(mask[4]==='1'){
            const gw='N0RPT', via='via '+gw, base=text;
            text=[text,via].filter(Boolean).join(' ');
            if(text.length>43){
                let prefix=parts.filter(Boolean).join(' '), suffix=[label,via].filter(Boolean).join(' ');
                if((prefix+' '+suffix).length>43)prefix=prefix.replace(/ Network$/i,'');
                if((prefix+' '+suffix).length>43)suffix=[label,gw].filter(Boolean).join(' ');
                text=[prefix.slice(0,42-suffix.length).trimEnd(),suffix].filter(Boolean).join(' ');
                if(/^(?:\d{3}\/\d{3}|(?:PHG|DFS|RNG)\d{4})|\/A=/i.test(text))text=base;
            }
        }
        if(row)row.textContent=gpsRev ? (text || 'No comment') : '';
        return text;
    });
    var text=comments[0], longest=Math.max.apply(null,comments.map(function(s){return s.length;}));
    sourceBoxes().forEach(function(e,i){e.disabled=!gpsRev||gpsBusy;q('gps-line-'+i).style.opacity=e.checked?'1':'.6';});
    gpsBoxes().forEach(function(e){e.disabled=!gpsRev || gpsBusy;});
    if (parts.some(function(p){return /[^A-Za-z0-9 .,:/+'()&@_#?=\-]/.test(p);})) message='Use plain letters, numbers and basic punctuation only.';
    else if (/^(?:\d{3}\/\d{3}|(?:PHG|DFS|RNG)\d{4})|\/A=/i.test(text)) message='Avoid APRS data codes in the comment.';
    else if (baseMax>43) message='Shorten the base comment by '+(baseMax-43)+' characters.';
    if(q('gps-preview')) q('gps-preview').textContent=gpsRev ? (text || 'No comment') : '';
    if(q('gps-count')) q('gps-count').textContent=gpsRev ? longest+' / 43 · longest preview'+(message ? ' · '+message : '') : '';
    ['gps-mode','gps-description','gps-info','gps-save'].forEach(function(id){ if(q(id)) q(id).disabled = !gpsRev || gpsBusy || (id==='gps-save' && !!message); });
    moduleBoxes().forEach(e=>{e.disabled=!gpsRev||gpsBusy||loginBusy;});
    if(q('gps-login-fields'))q('gps-login-fields').disabled=!loginRevision||loginBusy||gpsBusy;
    if(q('gps-refresh')) q('gps-refresh').disabled = gpsBusy||loginBusy;
    if(loginBusy)q('gps-save').disabled=true;
    if(q('gps-live')){
        q('gps-live').disabled=!gpsRev||gpsBusy||loginBusy||loginDirty||!!message;
        q('gps-stop').disabled=!gpsRev||gpsBusy||loginBusy;
        q('gps-login-fields').disabled=gpsCurrent==='live'||!loginRevision||loginBusy||gpsBusy;
    }
    return !message;
}
function gpsStatus(r){
    const p=r.publisher||{},live=r.mode==='live',when=t=>t?new Date(t*1000).toUTCString():'None yet';
    q('gps-state').textContent=(live?'Live APRS-IS · '+(p.state||'offline'):r.mode==='off'?'Off · No uploads':'Monitoring · No uploads')+(!r.online?' · GPS input offline':'');
    q('gps-stats').textContent='Eligible: '+r.eligible+' · Repeats held: '+(r.duplicate+r.limited)+' · Invalid or denied: '+((r.invalid||0)+(r.denied||0))+' · Last eligible: '+when(r.last_eligible)+' · Submitted: '+(p.sent||0)+' · Last submission: '+when(p.last_sent)+' · Unsent: '+(r.failed||0)+' · Connection errors: '+(p.errors||0);
    if(!loginDirty&&!loginBusy&&r.has_code)q('gps-login-status').textContent=live&&p.state==='verified'?'APRS-IS login verified':'Passcode saved';
    moduleBoxes().forEach(b=>{let c=q('gps-mod-count-'+b.value);if(c)c.textContent=r.online?(((r.by_module||{})[b.value]||0)+' eligible since restart'):'Offline';});
    sourceBoxes().forEach((b,i)=>{q('gps-hit-'+i).textContent=r.online?(((r.by_mode||{})[gpsSources[i]]||0)+' eligible'):'Offline';});
    q('gps-actions').hidden=false;q('gps-live').hidden=live;q('gps-stop').hidden=!live;
}
function gpsWatch(epoch){
    if(!mounted||epoch!==gpsEpoch)return;
    clearTimeout(gpsPoll);
    gpsPoll=setTimeout(async function(){
        if(!mounted||epoch!==gpsEpoch)return;
        if(document.hidden||q('sec-aprs')?.classList.contains('ops-away')||gpsBusy||loginBusy){gpsWatch(epoch);return;}
        let timer;
        try{
            const r=await Promise.race([URF.request('aprs_get',{}),new Promise((_,reject)=>{timer=setTimeout(reject,6500);})]);
            if(epoch!==gpsEpoch||!mounted)return;
            if(authLost(r)){setToken('');showLogin();return;}
            if(r.status!=='ok')throw Error();
            gpsStatus(r);
            if(r.rev!==gpsRev){q('gps-feedback').textContent='Settings changed elsewhere. Refresh before editing.';q('gps-save').disabled=true;q('gps-live').disabled=true;}
        }catch(e){if(mounted&&epoch===gpsEpoch)q('gps-state').textContent='Status unavailable · Refresh to check';}
        finally{clearTimeout(timer);gpsWatch(epoch);}
    },5000);
}
function gpsRequest(save,action) {
    if (!mounted || gpsBusy || (save && (!gpsRev || (action!=='stop'&&!gpsLocks())))) return;
    const mode=action==='stop'?'monitor':action==='start'?'live':val('gps-mode');
    if(save&&mode==='live'){
        if(loginDirty||!selectedModules()||!sourceMask().includes('1')){q('gps-feedback').textContent='Save the login and select at least one module and one input first.';return;}
        if(!confirm('Publish fresh GPS positions for ALL transmitting stations on '+selectedModules().split('').join(', ')+' via APRS-IS? Positions can appear publicly on aprs.fi.'))return;
    }
    if (loginBusy)return;
    if (!save && (gpsDirty||loginDirty) && !confirm('Discard unsaved GPS settings and reload?')) return;
    var epoch = ++gpsEpoch;
    gpsBusy = true; gpsLocks();
    q('gps-feedback').textContent = save ? 'Saving…' : 'Checking monitor…';
    adminPost(save ? 'aprs_save' : 'aprs_get', save ? {mode:mode,calls:action==='stop'?'':'comment:v5:'+JSON.stringify(gpsParts().concat(gpsMask(),sourceMask(),symbolChoice(),selectedModules())),rev:gpsRev} : {}, function (r) {
        if (!mounted || epoch !== gpsEpoch) return;
        gpsBusy = false;
        if(r.status !== 'ok' || !r.modules || !r.login_rev || typeof r.enabled_modules!=='string' || !gpsIcons.some(i=>i[0]===r.symbol) || !['live','monitor','off'].includes(r.mode) || r.locked!==(r.mode!=='live') || !['ysf','multi'].includes(r.source) || !/^[01]{4}$/.test(r.inputs) || typeof r.description !== 'string' || typeof r.info !== 'string' || !/^[01]{4,5}$/.test(r.labels)) {
            q('gps-feedback').textContent = r.message || 'GPS settings unavailable. Refresh to try again.';
            gpsLocks(); return;
        }
        gpsLabels[0]=r.reflector || '';gpsLabels[3]=r.ysf_number || '';
        gpsRev = r.rev; gpsDirty = false;gpsCurrent=r.mode;
        gpsModuleList(r);if(!save||!loginDirty)gpsLoginState(r);
        q('gps-summary').textContent=(r.reflector?r.reflector+' · ':'')+(r.enabled_modules?'Modules: '+r.enabled_modules.split('').join(', '):'No modules enabled')+' · SSID −1';
        symbolBoxes().forEach(e=>{e.checked=e.value===r.symbol;});
        gpsBoxes().forEach(function(e,i){e.checked=r.labels[i]==='1';});
        sourceBoxes().forEach(function(e,i){e.checked=r.inputs[i]==='1';q('gps-hit-'+i).textContent=r.online ? ((r.by_mode||{})[gpsSources[i]]||0)+' eligible' : 'Offline';});
        setVal('gps-description',r.description);setVal('gps-info',r.info);gpsLocks();
        setVal('gps-mode', r.mode);
        gpsStatus(r);gpsWatch(epoch);
        q('gps-feedback').textContent = save ? 'Settings saved.' : '';
    });
}

// OPS BEGIN
// These are legacy native actions, separate from the newer reviewed forms.
function confirmNativeAction(cmd,a){
    const prompts={
        block:()=>`Block traffic between ${a.a} and ${a.b}?`,
        unblock:()=>`Allow traffic between ${a.a} and ${a.b} again?`,
        block_reset:()=>`Replace all runtime protocol blocks with the configured defaults?`,
        clear_users:()=>`Clear URFD’s last-heard list? This cannot be undone.`,
        kerchunk:()=>`Send a live kerchunk to TG ${a.tg} on client ${a.client}?`,
        reconnect:()=>`Reconnect ${a.protocol}${a.client?' '+a.client:''}? Live traffic may be interrupted.`,
        credentials_flush:()=>`Flush the credentials cache? Future logins will use the configured credential store.`,
        tg_remove:()=>`Remove TG ${a.tg} from ${a.protocol}?`,
        tg_add:()=>`Apply TG ${a.tg} on ${a.protocol} to module ${a.module}?`,
        svxs_user_remove:()=>`Remove SVX login ${a.callsign}?`,
        mmdvm_user_remove:()=>`Remove MMDVM login ${a.dmrid}?`,
        svxs_user_add:()=>`Save the SVX login for ${a.callsign}?`,
        mmdvm_user_add:()=>`Save the MMDVM login for ${a.callsign||a.dmrid}?`
    };
    if(/^(mmdvm|svxs)_user_(add|remove)$/.test(cmd)){
        const ok=window.confirm(prompts[cmd]().replace(/^Save /,'Apply ')+' Temporary only: this changes logins immediately. On URFD restart, the configured logins return. Existing links are not disconnected.');
        if(ok)a.scope='until_restart';
        return ok;
    }
    if(Object.prototype.hasOwnProperty.call(prompts,cmd))return window.confirm(prompts[cmd]());
    const route=/^(ysf|dcs|dextra|dplus)_map_(add|remove)$/.exec(cmd);
    if(route)return window.confirm(`${route[2]==='remove'?'Remove':'Save'} ${route[1].toUpperCase()} mapping for module ${a.local_module}? This may affect a live link.`);
    return true;
}

// Within URF Admin closure: no second login, no external scripts.
let opEpoch=0, opTick=0, opDirty=false, opBusy=false;
function opsClear(){
 ++opEpoch; clearInterval(opTick);opDirty=false;opBusy=false;
 if(typeof logLines!=='undefined'){logLines=[];logSeq=0;logStart=0;logFilter='';}if(q('log-search'))q('log-search').value='';
 for(const id of ['ops-tabs','ops-pane','ops-note','ops-id','log-output','log-legend','mmdvm-peers-table-body','svxs-peers-table-body','mmdvm-user-table-body','svxs-user-table-body','cred-table-body','admin-alerts','cred-alerts','mmdvm-user-alerts','svxs-alerts','ops-access'])if(q(id))q(id).replaceChildren();
 if(q('admin-content'))q('admin-content').querySelectorAll('input[type=password]').forEach(x=>x.value='');
}
function opsMount(){
 const host=q('admin-content'), body=host.querySelector('.admin-body'),nav=host.querySelector('.admin-index');
 nav.insertAdjacentHTML('beforebegin','<aside id="ops-tabs" aria-label="Administration"></aside>');
 body.insertAdjacentHTML('afterbegin',`<div id="ops-shell"><div id="ops-id"></div><div id="ops-note" aria-live="polite"></div><div id="ops-pane"></div></div>`);
 body.append(nav);nav.classList.add('ops-old');nav.style.position='static';
 host.insertAdjacentHTML('beforeend',`<style>
 #admin-content .admin{gap:1.4rem;grid-template-columns:12rem minmax(0,1fr)}#admin-content .admin-body{gap:1.4rem;min-width:0}#admin-content .admin-body>*{min-width:0;max-width:100%;overflow-wrap:anywhere}#admin-content .ops-away{display:none!important}#admin-content .ops-old{grid-row:2;display:flex;flex-wrap:wrap}
 #ops-tabs{display:grid;gap:3px;position:sticky;top:12px}#ops-tabs button{border:1px solid transparent;background:none;text-align:left;font:inherit;font-size:.92rem;color:var(--ink);padding:.55rem .7rem;cursor:pointer;border-radius:6px}#ops-tabs button:hover{border-color:var(--rule)}#ops-tabs button[aria-current]{background:var(--panel-raised);box-shadow:inset 3px 0 var(--lcd);font-weight:650}#ops-tabs small,#ops-id,.ops-kicker{color:var(--graphite);text-transform:uppercase;font-size:.71rem;letter-spacing:.1em;font-weight:650}#ops-tabs small{margin:.9rem .6rem .24rem}#ops-tabs small:first-child{margin-top:0}
 #ops-shell,#ops-pane,.ops-stack{display:grid;gap:1rem;min-width:0}#ops-note:empty{display:none}#ops-note:not(:empty){border-left:3px solid var(--lcd);padding:.6rem .8rem;background:var(--panel-raised)}#ops-note[data-error=yes]{border-color:#ba4744}#ops-pane h2,#ops-pane h3,#ops-pane p{margin:0}#ops-pane .hint{line-height:1.5}#ops-pane .ops-item b,#ops-pane .hint{overflow-wrap:anywhere;min-width:0} #ops-pane textarea{resize:vertical} #ops-pane .ops-row{display:flex;align-items:center;flex-wrap:wrap;gap:.55rem;justify-content:space-between}.ops-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,10rem),1fr));gap:.7rem}.ops-card{background:var(--panel-raised);border:1px solid var(--rule);border-radius:8px;padding:1rem;min-width:0}.ops-card strong{font-size:1.6rem;display:block;margin-top:.35rem;font-variant-numeric:tabular-nums}.ops-item{border-bottom:1px solid var(--rule);padding:.62rem 0;font-size:.92rem}.ops-item span{min-width:0;overflow-wrap:anywhere}#ops-pane label{display:grid;gap:.38rem;min-width:0;font-size:.87rem}#ops-pane .field{width:100%;min-width:0;max-width:100%;box-sizing:border-box}#ops-pane .btn{white-space:normal;max-width:100%}#ops-pane label.ops-check{display:flex;gap:.4rem;align-items:center}#ops-pane form{margin:0}#ops-pane a{color:inherit}#ops-pane button{min-height:36px}#ops-pane details>summary{cursor:pointer;font-weight:600}#ops-pane details[open]>summary{margin-bottom:.9rem}
 #ops-pane summary{cursor:pointer;font-weight:650}#ops-pane details[open]>summary{margin-bottom:1rem}#ops-pane details{overflow-wrap:anywhere}#ops-pane .id-flag{border-left:3px solid #d79237;padding-left:.7rem}#ops-pane details input,#ops-pane details select{max-width:100%;min-width:0}#ops-pane details .ops-grid>label{min-width:0}
 @media(max-width:820px){#admin-content .admin{grid-template-columns:minmax(0,1fr);gap:1rem}#ops-tabs{position:static;display:flex;flex-wrap:wrap;gap:4px}#ops-tabs small{display:none}#ops-tabs button{padding:.38rem .6rem;border-color:var(--rule);font-size:.82rem}#admin-content .admin-body{overflow-x:auto}#ops-pane .ops-card{padding:.75rem}#ops-pane .ops-row{align-items:flex-start}}
 #ops-access .ops-row{display:flex;gap:.55rem;align-items:center;flex-wrap:wrap;justify-content:space-between}#ops-access label{display:grid;gap:.4rem;min-width:0}#ops-access .field{width:100%;box-sizing:border-box;min-width:0}#ops-access .btn{min-height:38px}#ops-access .hint{overflow-wrap:anywhere}#ops-access h3{margin:0}#ops-access form{margin:0}
 </style>`);
}
function opsStart(){
 opsClear();const current=opEpoch;
 const body=q('admin-content').querySelector('.admin-body');
 function sections(ids){for(const x of body.children){if(x.id==='ops-shell'||x.tagName==='STYLE')continue;x.classList.toggle('ops-away',!(ids.includes(x.id)||ids.includes('*')&&!['sec-aprs','sec-fm','sec-tc','sec-return'].includes(x.id)));}}
 sections([]);q('ops-note').textContent='Checking access…';
 adminPost('ops_me',{},me=>{
  if(current!==opEpoch||!mounted)return;
  if(me.status!=='ok'){q('ops-note').textContent='Operations unavailable. Sign out and check the local control service.';return;}
  if(me.owner)showOriginal();else{display('admin-login',false);display('admin-content',true);q('status-reflector').textContent=URF.state.info?.reflector?.callsign||'Reflector';q('status-version').textContent=URF.state.info?.version||'—';}
  q('ops-id').textContent=me.name+' · '+(me.owner?'Full administration':'Delegated access');
  const can=k=>me.owner||(me.rights||[]).includes(k), root=q('ops-pane'),note=q('ops-note');
  const list=[['Network','overview','Overview'],['','stations','Stations','stations.read'],['','protection','Network Protection','protection.read'],['','bridges','Bridges','bridges.read'],['','modules','Modules','modules.read'],['','gps','GPS / APRS','gps.read'],['','audio','Audio','audio.read'],['System','server','Server','server.read'],['','backups','Backups','backups.read'],['','notifications','Notifications','notifications.read'],['Access','security','Administrators','owner'],['','audit','Audit log','audit.read'],['','advanced','Protocol tools','owner']].filter(t=>!t[3]||can(t[3]));
  let serial=0,tab='overview';const S=URF.state,seenTabs=new Set();
  function el(tag,text,cl){const x=document.createElement(tag);if(text!=null)x.textContent=String(text);if(cl)x.className=cl;return x;}
  function box(cl='ops-stack'){return el('div',null,cl);}
  const hint=t=>el('p',t,'hint'),date=t=>t?new Date(Number(t)*1000).toLocaleString('en-GB'):'—';
  function btn(label,click,cl=''){const x=el('button',label,'btn '+cl);x.type='button';x.onclick=click;return x;}
  function line(title,extra,control){const x=box('ops-row ops-item');x.append(el('b',title),el('span',extra,'hint'));if(control)x.append(control);return x;}
  function message(m,bad=false){note.textContent=m;note.dataset.error=bad?'yes':'no';}
  function field(k,label,v='',opts=null,type='text',limits={}){let l=el('label',label),i=el(opts?'select':'input',null,'field');i.name=k;if(opts){for(const o of opts){const [id,t]=Array.isArray(o)?o:[o,o];i.add(new Option(t,id));}}else i.type=type;Object.assign(i,limits);i.value=v??'';l.append(i);return l;}
  function check(k,label,on,v='yes'){let l=el('label',null,'ops-check'),i=el('input');i.type='checkbox';i.name=k;i.value=v;i.checked=!!on;l.append(i,document.createTextNode(label));return l;}
  function form(title,fields,button,submit){let f=el('form',null,'ops-card ops-stack'),g=box('ops-grid'),b=el('button',button,'btn primary');g.append(...fields);f.append(el('h3',title),g,b);f.oninput=()=>{opDirty=true;};f.onsubmit=e=>{e.preventDefault();if(!opBusy)submit(Object.fromEntries(new FormData(f)),f);};return f;}
  function card(g,label,value){const c=box('ops-card');c.append(el('span',label,'ops-kicker'),el('strong',value));g.append(c);}
  function load(cmd,fn,args={}){const n=serial;adminPost(cmd,args,r=>{if(n!==serial||opEpoch!==current)return;if(r.status!=='ok'){message(r.message||'Could not load '+cmd,true);return;}fn(r);});}
  function save(cmd,args,question){if(opBusy||!confirm(question))return;opBusy=true;message('Checking and saving…');const n=serial;
   adminPost(cmd,args,r=>{if(current!==opEpoch)return;opBusy=false;if(n!==serial)return;if(r.status!=='ok'){message(r.message||'Request refused.',true);return;}opDirty=false;open(tab);message((r.message||'Saved.')+(r.restart_required?' Restart required before this is active.':''));});}
  function stations(target,limit){const air=Object.values(S.onAir||{}),heard=[...air,...(S.lastHeard||[])],seen=new Set();for(const x of heard){if(!x.cs||seen.has(x.cs)||seen.size>=limit)continue;seen.add(x.cs);const pick=tab==='stations'&&can('stations.write')?btn('Select',()=>{const i=root.querySelector('[name=call]');if(i){i.value=x.cs;i.focus();opDirty=true;}}):null;target.append(line(x.cs,[air.includes(x)?'On air':null,x.module,x.protocol,x.via].filter(Boolean).join(' · '),pick));}if(!seen.size)target.append(hint('No stations heard in this session.'));}
  function overview(){const g=box('ops-grid'),recent=box();root.append(g,el('h3','On air & recently heard'),recent);function update(){g.replaceChildren();recent.replaceChildren();card(g,'On air',Object.keys(S.onAir||{}).length);card(g,'Linked nodes',(S.links||[]).length);card(g,'Peers',(S.peers||[]).length);card(g,'Modules',Object.keys(S.modules||{}).length);stations(recent,6);}update();opTick=setInterval(update,2500);}
  // Both native access-list entry points use one revisioned helper. No file names from the browser.
  function accessLists(target){
   if(!me.owner||!target)return;
   const context=serial, live=()=>context===serial&&current===opEpoch&&target.isConnected;
   const msg=hint('Reading access lists…'), wrap=box();msg.setAttribute('role','status');
   const heading=box('ops-row');heading.append(el('b','Owner · Original access lists'),btn('Refresh lists',()=>{if(!opBusy&&(!opDirty||confirm('Discard unsaved changes and refresh this page?'))) {opDirty=false;open(tab);}},'quiet'));
   target.replaceChildren(heading,hint('Exact callsigns only. Changes are backed up. These lists are separate from station bans and Network Protection.'),msg,wrap);
   let mark=0;
   function draw(notice=''){
    const ver=++mark;
    adminPost('acl_get',{},v=>{
     if(!live()||ver!==mark)return;
     if(v.status!=='ok'){msg.textContent=v.message||'Lists unavailable. Refresh to retry.';return;}
     msg.textContent=notice;wrap.replaceChildren();
     for(const which of ['blacklist','whitelist']){
      const entries=v[which],white=which==='whitelist',title=white?'Whitelist':'Blacklist',slot=box(),rows=box(),state=hint('Checking Gatekeeper…');
      const openList=xs=>!xs.length||xs.some(x=>x.call.startsWith('*'));
      const header=box('ops-row');header.append(el('h3',title+' · '+entries.length),state);wrap.append(header,slot,rows);
      function compare(){
       if(!live()||mark!==ver)return;
       adminPost(which+'_list',{},z=>{
        if(!live()||mark!==ver)return;
        if(z.status!=='ok'||z.unreadable){state.textContent='Gatekeeper status unavailable. Check before editing.';return;}
        const key=xs=>JSON.stringify(xs.map(e=>[e.callsign||e.call,e.note||'']).sort());
        const match=key(z.entries)===key(entries);
        state.textContent=match?'Gatekeeper matches'+(white?(z.admits_all?' · Open':' · Restricted'):''):'Saved file differs from Gatekeeper. Reload may take 30 seconds.';
        if(!match&&++tries<=8)setTimeout(compare,4500);
       });
      }
      let tries=0;compare();
      function apply(action,call,note='',original=''){
       if(opBusy||!live()||mark!==ver)return;
       const after=action==='remove'?entries.filter(e=>e.call!==call):action==='add'?[...entries,{call}]:entries;
       const confirmCode=white&&openList(entries)!==openList(after)?(openList(after)?'open':'restrict'):'change';
       const warning=confirmCode==='restrict'?'This will refuse ALL unlisted callsigns, including callers over interlinks.':confirmCode==='open'?'This will reopen access to unlisted callers.':'';
       if(warning&&!confirm(warning+' Continue?'))return;
       const description=action==='edit'?(original===call?'Update the note for '+call:'Replace '+original+' with '+call):action==='remove'?'Remove '+call:'Add '+call;
       if(!confirm(`${description} · ${title}?${warning?' '+warning:''} Allow up to 30 seconds for reload.`))return;
       opBusy=true;msg.textContent='Saving…';
       adminPost('acl_change',{rev:v.rev,which,action,original,call,note,confirm:confirmCode},r=>{
        if(!live())return;opBusy=false;
        if(r.status!=='ok'){msg.textContent=r.message||'Save refused. Refresh and review.';return;}
        opDirty=false;draw(r.message||'Saved. Verifying Gatekeeper…');
       });
      }
      function editor(row){
       const f=form(row?'Edit '+row.call:'Add to '+which,[field('call','Callsign',row?.call||'',null,'text',{required:true,minLength:3,maxLength:8,pattern:'[A-Za-z0-9]{3,8}',autocomplete:'off'}),field('note','Note · optional',row?.note||'',null,'text',{maxLength:80})],row?'Review changes':'Review addition',a=>apply(row?'edit':'add',a.call.trim().toUpperCase(),a.note.trim(),row?.call||''));
       f.id='id-'+which;slot.replaceChildren(f);
       if(row){f.append(btn('Cancel edit',()=>{opDirty=false;editor();},'quiet'));f.elements.call.focus();f.scrollIntoView({block:'nearest'});}
      }
      editor();
      if(!entries.length)rows.append(hint(white?'Empty: every callsign may link, subject to the other controls.':'No callsigns on this list.'));
      for(const e of entries){
       const tools=box('ops-row'),exact=/^(?=.*[A-Z])(?=.*[0-9])[A-Z0-9]{3,8}$/.test(e.call)&&entries.filter(x=>x.call===e.call).length===1;
       if(exact){
        if(e.note.length<=80){const edit=btn('Edit',()=>{if(!opBusy&&(!opDirty||confirm('Discard the unsaved draft?'))){opDirty=false;editor(e);}});edit.dataset.edit=which;tools.append(edit);}
        const remove=btn('Remove',()=>apply('remove',e.call),'danger');remove.dataset.remove=which;tools.append(remove);
       }else tools.append(hint('Legacy or duplicate rule · manual review'));
       rows.append(line(e.call,e.note||'—',tools));
      }
     }
    });
   }
   draw();
  }

  function identities(){
   const host=box();root.append(host);
   load('identity_get',r=>{
    const full=me.owner&&r.full===true, moderate=full||can('radio.write');
    const kindName={ip:'Gateway IP',ysf:'YSF Radio ID',dmr:'DMR ID',pin:'Callsign binding'};
    const reasons=['Abuse','Interference','Impersonation','Loop','Operator request','Other'];
    const reveal=(title,start=false)=>{const d=el('details',null,'ops-card');d.open=start;d.append(el('summary',title));const body=box();d.append(body);host.append(d);return body;};
    function fill(form,fields){for(const [k,v] of Object.entries(fields))form.elements.namedItem(k).value=v;form.closest('details').open=true;opDirty=true;form.scrollIntoView({block:'nearest'});}
    // Keep historic events distinct from restrictions now in force.
    const recent=r.recent||[],flags=recent.filter(x=>/review|mismatch/.test(x.result));
    const stats=box('ops-grid');card(stats,'In recent view',recent.length);card(stats,'Review signals',flags.length);card(stats,'ID & network rules',r.rules.length);host.append(el('h3','Station identities'),stats,
     hint('These are claims, not proof of identity. A changed Radio ID could mean a second radio. A shared ID could be a bridge. Verify independently before restricting anyone.'),
     hint(full?'Owner only · full connection addresses. Other administrators receive masked data.':'Addresses are masked by the server. No full IPs are available here.'));
    const observed=reveal('Recent activity & conflicts',true),rules=reveal('Manual ID rules & bindings',r.rules.length>0),links=reveal('Connected gateways · '+r.links.length);
    let ban,pin;
    function action(row,op){
     const a={...row,op,rev:r.rev,confirm:row.kind==='ip'?'shared':row.kind==='pin'?row.mode:row.kind};
     if(op==='remove')a.minutes=0;
     const life=a.minutes?`for ${a.minutes} min`:'until removed';let question=`${op==='add'?'Apply':'Remove'} ${kindName[a.kind]} · ${a.value}${op==='add'?' '+life:''}?`;
     if(a.kind==='ip'){
      const matches=r.links.filter(x=>x.ip===a.value).map(x=>x.gateway).join(', ');
      if(op==='add'&&!confirm(`Shared address warning: ${matches||'other gateways or users'} may use this address. This affects every direct station behind it, not just one caller. Continue?`))return;
      question+='\nExact source address only. Affects direct TX and new link checks, not the host firewall.';
     }else if(a.kind==='pin')question+=`\n${a.family.toUpperCase()} · ${a.radio} · ${a.gateway||'any gateway'} · ${a.source||'any IP'}\n${a.mode==='strict'?'Strict: unlisted or missing IDs on this mode are refused; other modes are not covered.':'Watch: flag mismatches without blocking.'}`;
     else question+='\nRadio IDs can be shared or copied. This affects matching new transmissions under any callsign.';
     if(op==='add'&&a.mode!=='watch')question+='\nManual restriction: effective even when Network Protection is monitoring.';
     save('identity_set',a,question);
    }
    const duration=()=>field('minutes','Minutes · 0 = until removed',15,null,'number',{min:0,max:43200,required:true});
    if(moderate){
     const panel=reveal('Ban a Radio ID'+(full?' or IP address':''));
     const choices=[['ysf','YSF Radio ID'],['dmr','DMR ID']];if(full)choices.push(['ip','Exact IP address']);
     ban=form('Manual ban',[field('kind','Identifier','ysf',choices),field('value','Exact value','',null,'text',{required:true,maxLength:45,autocomplete:'off'}),duration(),field('reason','Reason','Abuse',reasons)],'Review ban',a=>action({...a,value:a.value.trim(),minutes:+a.minutes},'add'));ban.id='id-ban';
     panel.append(hint('YSF: five case-sensitive characters in a supported radio header. DMR: numeric subscriber ID. Missing IDs are not a match.'),ban);
    }
    if(full){
     const panel=reveal('Protect a callsign');
     pin=form('Approved combination',[field('value','Callsign','',null,'text',{required:true,maxLength:8}),field('family','Mode','ysf',[['ysf','YSF'],['dmr','DMR']]),field('radio','Radio ID','',null,'text',{required:true,maxLength:8}),field('gateway','Gateway · optional','',null,'text',{maxLength:8}),field('source','Gateway IP · optional','',null,'text',{maxLength:45,autocomplete:'off'}),field('mode','On mismatch','watch',[['watch','Watch only'],['strict','Refuse TX']]),field('minutes','Minutes · 0 = until removed',0,null,'number',{min:0,max:43200,required:true})],'Review binding',a=>action({...a,value:a.value.trim().toUpperCase(),radio:a.radio.trim(),gateway:a.gateway.trim().toUpperCase(),source:a.source.trim(),kind:'pin',minutes:+a.minutes,reason:'Impersonation'},'add'));pin.id='id-pin';panel.append(hint('Confirm the ID with the operator independently. No automatic enrolment. All supplied fields must match. Use Watch first. Multiple strict rows for one call and mode are alternatives; Watch never overrides Strict. A changing gateway IP can lock out a legitimate user.'),pin);
    }
    observed.append(hint('Up to 80 recent identity checks in memory · last 24 hours or since restart. This is not proof of audio delivery. Refresh for updates.'));
    if(!recent.length)observed.append(hint('No new transmissions observed.'));
    for(const x of recent){
     const family=x.proto==='YSF'?'ysf':'dmr',tools=box('ops-row');
     if(x.radio&&ban)tools.append(btn('Select ID',()=>fill(ban,{kind:family,value:x.radio})));
     if(x.radio&&pin)tools.append(btn('Review binding',()=>fill(pin,{value:x.call,radio:x.radio,family,gateway:x.gateway,source:'',mode:'watch'})));
     const row=line(`${x.call} · ${x.result}`,[date(x.ts),x.proto+' '+x.module,'via '+x.gateway,x.radio?'ID '+x.radio:'No usable ID',x.ip].filter(Boolean).join(' · '),tools);if(/review|mismatch/.test(x.result))row.classList.add('id-flag');observed.append(row);
    }
    for(const x of r.links){const button=full&&x.blockable?btn('Select IP',()=>fill(ban,{kind:'ip',value:x.ip})):null;links.append(line(x.gateway,[x.proto,x.ip||'unavailable',x.direct?'Direct':'Bridge / peer'].join(' · '),button));}
    if(!r.rules.length)rules.append(hint('No ID or network rules visible.'));
    for(const z of r.rules){const desc=[z.family,z.radio,z.gateway,z.source,z.mode,z.reason,z.until?'Ends '+date(z.until):'Until removed'].filter(Boolean);rules.append(line(kindName[z.kind]+' · '+z.value,desc.join(' · '),moderate?btn('Remove',()=>action(z,'remove')):null));}
    if(can('audit.read')){
     const past=reveal('Previous actions · recent audit');load('ops_audit',a=>{
      for(const e of a.events.filter(x=>/^(identity:|station_set:|blacklist:|whitelist:)/.test(x.action)))past.append(line(e.action,[e.target,e.actor,e.result,date(e.ts)].filter(Boolean).join(' · ')));
      if(!past.childElementCount)past.append(hint('No station actions in the most recent 100 audit entries.'));
     });
    }
    if(full){
     accessLists(reveal('Original blacklist & whitelist'));
    }
   });
  }
  function protection(){
   const names={off:'Off',monitor:'Monitor only',enforce:'Enforcing'},write=can('protection.write');
   const metrics=box('ops-grid'),info=hint('Reading protection policy…'),active=box(),history=box(),editor=box(),paths=hint('');
   root.append(metrics,info,el('h3','Lockouts & quarantines'),active,editor,el('h3','Recent incidents'),history);
   let revision=null;
   function act(v,action){
    if(opDirty){message('Save or discard your settings before changing a lock.',true);return;}
    save('guard_action',{rev:revision,action,lock:v.id,seconds:300},(action==='release'?'Release':'Extend by 5 minutes')+' · '+(v.call||'return path')+' · '+v.path+(v.preview?' (simulation)':'')+'?');
   }
   function draw(r){
    metrics.replaceChildren();card(metrics,'Protection',names[r.config.mode]);card(metrics,'Voice calls',r.observed);card(metrics,'Incidents',r.triggered);card(metrics,r.config.mode==='monitor'?'Simulated holds':'Active holds',r.active);
    info.textContent=({off:'Protection is off.',monitor:'Monitor only. No new audio or link restrictions are applied.',enforce:'Enforcing. Automatic actions are temporary. Permanent bans remain manual.'})[r.config.mode]+' Existing Stations rules and the Audio hard limit still apply. Counts and recent events reset on restart. See Audit log for received incident summaries.'+(r.missed?' Undelivered incident receipts: '+r.missed+'.':'');
    active.replaceChildren();history.replaceChildren();
    paths.textContent='Observed paths · '+(r.paths.join(' · ')||'Waiting for voice traffic');
    if(revision!==null&&revision!==r.rev)message('Settings changed in another session. Refresh before saving.',true);
    if(!r.active)active.append(hint('No active restrictions from Network Protection.'));
    for(const v of r.locks){
     let controls=box('ops-row');if(write)controls.append(btn('Release',()=>act(v,'release')),btn('+5 min',()=>act(v,'extend'),'quiet'));
     active.append(line((v.preview?'Would hold · ':'')+(v.call||'Bridge TX')+' · '+v.path,v.reason+' · strike '+v.strike+' · '+v.seconds+' s remaining',controls));
    }
    if(r.active>r.locks.length)active.append(hint('Showing the first '+r.locks.length+' of '+r.active+'.'));
    if(!r.events.length)history.append(hint('No incidents since start.'));
    for(const v of r.events){
     const label=v.advisory?'Advisory':v.preview?'Simulation':'Enforced';
     history.append(line(label+' · '+v.reason+' · '+(v.call||'Unknown'),[date(v.time),v.path,v.proof,v.seconds? v.seconds+' s · strike '+v.strike:''].filter(Boolean).join(' · ')));
    }
   }
   function settings(r){
    const c=r.config;revision=r.rev;
    if(!write){editor.append(hint('Read only · contact an administrator for policy changes.'),paths);return;}
    const f=el('form',null,'ops-stack'),toggles=[],numbers=[],lists=[];
    f.oninput=()=>{opDirty=true;};
    const mode=field('mode','Operating mode',c.mode,[['off','Off'],['monitor','Monitor only'],['enforce','Enforce']]);
    const groups=box('ops-card ops-stack');groups.append(mode,hint('Changing mode clears temporary holds and strike counts. Rule edits apply to new calls. Gateway and route changes can affect every user behind that link.'));
    const checks=box('ops-grid');for(const [key,label] of [['rapid','Rapid PTT'],['shorts','Kerchunks'],['timeout','Stuck TX'],['loops','Audio loops'],['quarantine','Bridge quarantine'],['escalate','Escalating holds']]){toggles.push(key);checks.append(check(key,label,c[key]));}groups.append(checks);f.append(groups);
    function group(name,copy,items){const d=el('details',null,'ops-card'),grid=box('ops-grid');d.append(el('summary',name),hint(copy),grid);grid.style.marginTop='.8rem';
     for(const [k,title,min,max] of items){numbers.push(k);grid.append(field(k,title,c[k],null,'number',{min,max,required:true,step:1}));}f.append(d);return d;}
    group('PTT, short calls & stuck TX','Only admitted voice counts, not polls. Individual holds follow a caller on one gateway session and room. Unknown or shared identities are advisory for timeouts.',[
     ['rapidCount','Rapid calls',2,50],['rapidWindow','Within (s)',2,120],['rapidHold','Rapid hold (s)',1,86400],['shortCount','Short calls',2,50],['shortMs','Shorter than (ms)',100,3000],['shortWindow','Within (s)',2,300],['shortHold','Short-call hold (s)',1,86400],['maxTx','Continuous TX (s)',5,3600],['timeoutHold','Stuck TX hold (s)',1,86400]]);
    const loop=group('Audio loops & trusted bridge paths','Timing alone is advisory. Only exact bridge paths listed below can be quarantined after repeat fingerprint matches. Leave blank to monitor loops only. Never add a shared repeater.',[['loopCount','Matching returns',2,6],['loopWindow','Look-back (s)',3,60],['loopHold','Quarantine (s)',1,3600]]);
    function list(container,k,title,help){const l=el('label',title),t=el('textarea',null,'field');t.name=k;t.rows=2;t.value=c[k].join('\n');t.maxLength=1700;t.spellcheck=false;l.append(t);container.append(l,hint(help));lists.push(k);}
    loop.append(paths);list(loop,'bridges','Bridge paths eligible for quarantine','One per line: MODE:GATEWAY:ROOM. Use observed paths only. Duplicate labels may refer to more than one connection.');
    group('Repeat offences','These are minimum holds, never shorter than the first one. No automatic permanent bans.',[['second','Second (s)',1,86400],['third','Third (s)',1,86400],['fourth','Fourth and later (s)',1,86400],['forgetHours','Forget after (hours)',1,168]]);
    const rules=group('Exemptions & manual filters','Exact entries only · up to 32 per list. Manual TX, RX and link filters apply only in Enforce. Clear an entry and save to remove it. Manage permanent callsign bans under Stations.',[]);
    const help='One per line: CALL:N0ABC, ID:123456 (DMR), GW:N0RPT, MODE:YSF, ROOM:B, PEER:URF123 or PATH:YSF:N0RPT:A.';
    list(rules,'exempt','Exempt from automatic rules',help+' Cannot bypass Stations bans or manual filters.');list(rules,'denyTx','Block incoming TX',help);list(rules,'denyRx','Block outgoing audio to YSF listeners','YSF:N0RPT:A. Add the matching TX path above to block both directions.');list(rules,'denyLink','Refuse new links by gateway callsign','Gatekeeper-managed links only. Not a disconnect command.');
    const saveBtn=el('button','Save protection','btn primary');saveBtn.type='submit';f.append(saveBtn);editor.append(f);
    f.addEventListener('invalid',e=>{const d=e.target.closest('details');if(d)d.open=true;},true);
    f.onsubmit=e=>{e.preventDefault();const controls=f.elements,config={mode:controls.namedItem('mode').value};
     for(const k of numbers)config[k]=Number(controls.namedItem(k).value);
     for(const k of toggles)config[k]=controls.namedItem(k).checked;
     for(const k of lists)config[k]=[...new Set(controls.namedItem(k).value.toUpperCase().split(/[\n,]+/).map(v=>v.trim()).filter(Boolean))].sort();
     if(config.second>config.third||config.third>config.fourth){message('Repeat holds must increase or stay the same.',true);return;}
     save('guard_save',{rev:revision,config,confirm:config.mode},config.mode==='enforce'?'ENFORCE these rules now? Matching traffic can be blocked immediately.':'Save protection in '+names[config.mode]+' mode? No protection rules will block traffic.');
    };
   }
   load('guard_get',r=>{draw(r);settings(r);opTick=setInterval(()=>{if(tab==='protection'&&!opBusy&&!document.hidden)load('guard_get',draw);},3000);});
  }

  function moderation(){root.append(hint('Select a callsign or enter one below. A kick targets the current transmission, not everyone on the gateway.'));
   const limit=()=>{let f=root.querySelector('form');if(!f)return;let m=f.elements.minutes;m.disabled=!['mute','ban'].includes(f.elements.action.value);m.parentElement.style.display=m.disabled?'none':'';};
   queueMicrotask(()=>{let f=root.querySelector('form');if(f&&f.elements.action?.tagName==='SELECT'){f.elements.action.onchange=limit;limit();}});
   if(can('stations.write'))root.append(form('Station action',[field('call','Station callsign','',null,'text',{required:true,maxLength:8}),field('action','Action','kick',[['kick','Kick transmission'],['mute','Mute'],['ban','Temporary ban'],['permanent','Permanent ban'],['clear','Clear restriction']]),field('reason','Reason','Operator request',['Operator request','Abuse','Interference','Impersonation','Loop','Other']),field('minutes','Timed actions · minutes',15,null,'number',{min:1,max:1440,required:true})],'Review action',a=>{let act=a.action,call=a.call.trim().toUpperCase(),minutes=['mute','ban'].includes(act)?+a.minutes:0;save('station_set',{call,action:act==='permanent'?'ban':act,minutes,reason:a.reason},`${act==='permanent'?'Permanently ban':act} ${call}${minutes?' for '+minutes+' min':''}?`);}));
   let rules=box(),recent=box();root.append(el('h3','Active restrictions'),rules,el('h3','Recent stations'),recent);stations(recent,25);identities();load('station_get',r=>{for(let i of r.rules||[])rules.append(line(i.call,i.action+' · '+(i.until?date(i.until):'Permanent'),can('stations.write')?btn('Clear',()=>save('station_set',{call:i.call,action:'clear',minutes:0,reason:''},'Clear restriction on '+i.call+'?')):null));if(!rules.childElementCount)rules.append(hint('No restrictions.'));});}
  function audio(){load('audio_get',r=>{root.append(hint('USRP / AllStar trims are added to the configured gain (±12 dB). The time limit applies across modes: 5–3600 seconds, or 0 to disable.'),line('Timed out since start',r.cutoffs??'—'));if(can('audio.write'))root.append(form('Audio settings',[field('rx','Receive · dB',r.rx,null,'number',{min:-12,max:12,required:true}),field('tx','Transmit · dB',r.tx,null,'number',{min:-12,max:12,required:true}),field('timeout','Limit · seconds',r.timeout,null,'number',{min:0,max:3600,required:true})],'Review settings',a=>save('audio_set',{rx:+a.rx,tx:+a.tx,timeout:+a.timeout,rev:r.rev},`Apply RX ${a.rx} dB, TX ${a.tx} dB and timeout ${a.timeout}s?`)));else root.append(line('RX / TX',`${r.rx} / ${r.tx} dB · limit ${r.timeout}s`));});if(!me.owner){refreshTCStats();opTick=setInterval(refreshTCStats,10000);}}
  function gps(){root.append(hint('Recent submissions to APRS-IS · 30 minutes in memory. Open APRS.fi to check the public position. A submission is not proof of a map update.'));const rows=box();root.append(rows);const refresh=()=>load('gps_reports',r=>{rows.replaceChildren();for(const v of r.reports||[]){let a=el('a','View location ↗');a.href='https://aprs.fi/#!call=a%2F'+encodeURIComponent(v.call);a.target='_blank';a.rel='noopener noreferrer';rows.append(line(v.call,[v.module,v.mode,date(v.ts)].join(' · '),a));}if(!rows.childElementCount)rows.append(hint('No recent submissions recorded.'));});refresh();opTick=setInterval(refresh,15000);}
  function security(){load('ops_users',r=>{const slot=box();root.append(hint('The main owner account stays in URFD. Saving revokes all sessions for the edited account. Restore, credentials, restarts and account management are owner-only.'),slot);
   function editor(u){const fields=[field('name','Username',u?.name||'',null,'text',{readOnly:!!u,required:true,pattern:'[a-z][a-z0-9_.\\x2d]{2,30}'}),field('password',u?'New password · blank keeps existing':'Password · 16+ characters','',null,'password',{minLength:16,maxLength:128,required:!u,autocomplete:'new-password'}),check('enabled','Enabled',!u||u.enabled)];for(let p of r.permissions)fields.push(check('right',p,u?.rights.includes(p),p));slot.replaceChildren(form(u?'Edit '+u.name:'New administrator',fields,'Review access',(a,f)=>{let rights=new FormData(f).getAll('right');for(let p of rights)if(p.endsWith('.write')&&r.permissions.includes(p.replace('.write','.read'))&&!rights.includes(p.replace('.write','.read')))rights.push(p.replace('.write','.read'));if(rights.includes('radio.write')&&!rights.includes('stations.read'))rights.push('stations.read');save('ops_user_save',{name:a.name,enabled:!!a.enabled,password:a.password,rev:r.rev,rights},`${a.enabled?'Save permissions for':'Disable'} ${a.name}?`);}));}
   editor();root.append(btn('New administrator',()=>editor()));for(let u of r.users)root.append(line(u.name,u.enabled?u.rights.join(', ')||'No permissions':'Disabled',btn('Edit',()=>editor(u))));});}
  function audit(){load('ops_audit',r=>{const rows=box();for(let v of r.events)rows.append(line(v.actor+' · '+v.action,[v.target,v.result,date(v.ts)].filter(Boolean).join(' · ')));root.append(hint('Latest 100 events · account changes, sign-ins, denied requests and administrative actions.'),rows);});}
  function modules(){root.append(hint('Names and new modules are saved to the INI. They need a scheduled reflector restart. Creating a room does not assign a vocoder.'));
   load('module_get',r=>{let slot=box();root.append(slot);function editor(m){const left=[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].filter(x=>!r.modules.some(y=>y.module===x));if(!m&&!left.length){slot.replaceChildren();return;}slot.replaceChildren(form(m?'Rename room':'Create room',[field('module','Module',m?.module||left[0],m?[m.module]:left),field('name','Room name',m?.name||'',null,'text',{maxLength:40,required:true})],'Review room',a=>save('module_save',{...a,rev:r.rev},`Save ${a.module} as ${a.name}? This does not restart URFD.`)));}
    const write=can('modules.write');if(write)editor();for(const m of r.modules)root.append(line('Module '+m.module,m.name||'Unnamed',write?btn('Rename',()=>editor(m)):null));if(write)root.append(btn('New room',()=>editor()));if(can('bridges.read'))root.append(btn('Manage routing',()=>open('bridges')));});}
  function bridges(){root.append(hint('Configured routes are separate from current links. Interlink edits may take effect immediately. INI routes need a restart. AllStar requires a configured transcoder or a fresh idle snapshot confirming its destination.'),el('h3','Configured routes'));
   let routes=box();root.append(routes);load('bridge_get',r=>{if(!r.bridges.length)routes.append(hint('No editable routes found.'));for(const b of r.bridges){let edit=()=>{const f=form(b.name,[field('module',b.multi?'Modules · e.g. AB':'Destination module',b.module,b.multi?null:[...r.modules],'text',{required:true,maxLength:26})],'Review routing',a=>save('bridge_save',{key:b.key,module:a.module.toUpperCase(),rev:r.rev},`Change ${b.name} from ${b.module} to ${a.module}? ${b.multi?'This may affect a live peer.':'Requires restart.'}`));f.append(btn('Cancel',()=>open('bridges')));row.replaceWith(f);};let row=line(b.name,b.module,can('bridges.write')?btn('Route',edit):null);routes.append(row);}});
   if(me.owner)root.append(btn('Talkgroups & protocol controls',()=>open('advanced')));root.append(el('h3','Live links & peers'));const links=box();root.append(links);const update=()=>{links.replaceChildren();for(const v of [...(S.links||[]),...(S.peers||[])])links.append(line(v.callsign||'—',[v.protocol,v.modules||v.reflector_module].filter(Boolean).join(' · ')));if(!links.childElementCount)links.append(hint('No links reported.'));};update();opTick=setInterval(update,5000);}
  function server(){let g=box('ops-grid');root.append(g);load('server_get',r=>{let m=r.metrics;for(let [k,v] of [['Memory',m.memory],['Disk',m.disk],['Load · 1 min',m.load]])card(g,k,v==null?'—':v+(k.startsWith('Load')?'':'%'));root.append(hint('Only explicitly enabled non-radio helpers can restart when idle. The reflector, transcoder and AllStar remain protected.'));for(const [k,v] of Object.entries(m.services||{}))root.append(line(k,v,me.owner&&r.restartable.includes(k)?btn('Restart',()=>save('server_restart',{service:k,confirm:k},`Restart ${k}? This will briefly interrupt this helper.`)):null));if(me.owner)root.append(btn('Check upstream release',()=>load('server_updates',x=>message(x.message))));});}
  function backups(){root.append(hint('URFD INI and interlink only. Automatic daily snapshot plus one before every edit here. The newest 32 are kept privately, including credentials stored in the INI. Restoring may change the owner login.'));
   if(can('backups.write'))root.append(btn('Create backup',()=>save('backup_create',{},'Create a protected configuration backup?')));load('backup_list',r=>{if(!r.backups.length)root.append(hint('No snapshots yet.'));for(const b of r.backups)root.append(line(date(b.ts),b.id.slice(-8),me.owner?btn('Restore',()=>{if(prompt('Type RESTORE to replace the INI and interlink from '+date(b.ts))==='RESTORE')save('backup_restore',{backup_id:b.id,rev:r.rev},'Restore now? This may change peer connections immediately. No restart will be issued.');},'danger'):null));});}
  function notifications(){root.append(hint('Telegram checks reflector health and watched callsigns every 30 seconds. Three missed checks trigger one alert, followed by recovery. Only a preconfigured destination is permitted.'));load('notify_get',r=>{root.append(line('Telegram',r.enabled?'Enabled':'Off'),line('Delivery',!r.ready?'Credentials not configured':r.error?'Failed — check destination':r.last_delivery?date(r.last_delivery):'Configured'),line('Current alerts',(r.down||[]).join(', ')||'None'));if(me.owner)root.append(form('Alert settings',[check('enabled','Enable Telegram',r.enabled),check('guard','Enforced protection events · reasons only, grouped every 5 min',r.guard),field('targets','Bridge callsigns · comma separated',(r.targets||[]).join(', '))],'Review notifications',a=>save('notify_save',{enabled:!!a.enabled,guard:!!a.guard,targets:a.targets.toUpperCase().split(/[\s,]+/).filter(Boolean),rev:r.rev},a.enabled?'Allow Telegram for selected alerts, including protection only if ticked?':'Disable Telegram notifications?')));});}
  function open(k){if(opBusy||(opDirty&&!confirm('Discard unsaved changes?')))return;serial++;tab=k;clearInterval(opTick);opDirty=false;message('');root.replaceChildren();q('ops-access')?.replaceChildren();
   const prem=me.owner?{advanced:['*'],audio:['sec-fm','sec-tc'],gps:['sec-aprs'],modules:['sec-return']}:{audio:['sec-tc']};sections(prem[k]||[]);
   if(me.owner&&!seenTabs.has(k)){seenTabs.add(k);if(k==='audio')readFm();if(k==='modules')readReturns();if(k==='gps')gpsRequest(false);}
   const top=box('ops-row');top.append(el('h2',list.find(t=>t[1]===k)[2]),btn('Refresh',()=>open(k),'quiet'));root.append(top);
   for(const b of q('ops-tabs').querySelectorAll('button')){if(b.dataset.opsTab===k)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');}
   const render={overview,protection,stations:moderation,modules,bridges,server,backups,notifications,gps,audio,security,audit,advanced:()=>root.append(hint('Native talkgroups, network mappings, protocol controls, access lists, maintenance and logs.'))};if(render[k])render[k]();if(k==='audio'&&me.owner)refreshTCStats();if(k==='advanced'&&me.owner){accessLists(q('ops-access'));refreshStatus();refreshLog();refreshCredentials();refreshTGList();refreshYsfMapList();refreshDcsMapList();refreshMmdvmUserList();refreshSvxsUserList();}
  }
  for(const b of body.querySelectorAll('.admin-index [data-jump]'))b.onclick=()=>{if(!me.owner||current!==opEpoch)return;open(b.dataset.jump);if(tab===b.dataset.jump)q(b.dataset.section)?.scrollIntoView({block:'start'});};
  for(let [group,k,title] of list){if(group)q('ops-tabs').append(el('small',group));const b=btn(title,()=>open(k));b.dataset.opsTab=k;q('ops-tabs').append(b);}open('overview');
 });
}

// OPS END
function showLogin() {
    opsClear();
    clearGps(); clearReturns(); clearFm();
    stopRefresh();
    display('admin-content', false);
    display('admin-login', true);
    focusLogin();
}

// the user field first, the password field when a user is already filled in
function focusLogin() { var e = q(val('admin-user') ? 'admin-password' : 'admin-user'); if (e) e.focus(); }

function stopRefresh() { if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; } }

function showAdmin() {display('admin-login',false);display('admin-content',true);opsStart();}
function showOriginal() {
    logLines = []; logSeq = 0; logStart = 0; logFilter = '';
    display('admin-login', false);
    display('admin-content', true);
    clearGps();clearReturns();clearFm();
    // Native tools query their data on entry, not from an unrelated tab.
    // Auto-refresh every 10s
    stopRefresh();
    refreshTimer = setInterval(function () {
        if (document.hidden || !mounted) return;
        const active=document.querySelector('#ops-tabs [aria-current=page]')?.dataset.opsTab;
        if(active==='audio')refreshTCStats();
        if(active!=='advanced')return;
        refreshTGList();
        refreshDcsMapList();
        refreshYsfMapList();
        refreshSvxsUserList();
        refreshMmdvmUserList();
        refreshMmdvmPeerList();
        refreshSvxsPeerList();
        refreshPluginSections();
        refreshCredentials();
        refreshLog();
    }, 10000);
}

// the login of this tab again, after a reload or a new connection
function resume() {
    var t = getToken();
    if (!t) { showLogin(); return; }
    URF.request('auth', { token: t }).then(function (resp) {
        if (!mounted) return;
        if (resp.status === 'ok') showAdmin();
        else {
            if (authLost(resp)) setToken('');
            showLogin();
            if (resp.message && !authLost(resp)) {
                q('login-error').textContent = resp.message;
                display('login-error', true);
            }
        }
    });
}

function doLogin() {
    var pw = val('admin-password');
    URF.request('auth', { user: val('admin-user').trim(), password: pw }).then(function (resp) {
        if (resp.status === 'ok' && resp.token) {
            setToken(resp.token);
            setVal('admin-password', '');
            display('login-error', false);
            showAdmin();
        } else {
            q('login-error').textContent = resp.message || 'Not accepted. Use [Admin] User and Password from urfd.ini.';
            display('login-error', true);
            setVal('admin-password', '');
            q('admin-password').focus();
        }
    });
}

function doLogout() {
    stopRefresh();
    URF.request('logout').then(function () {
        setToken('');
        showLogin();
    });
}

function refreshTGList() {
    adminPost('tg_list', {}, function (resp) {
        var body = tbody('tg-table-body');
        if (resp.status === 'ok' && resp.mappings) {
            resp.mappings.forEach(function (m) {
                var typeLabel;
                if (m['static'] && m['primary']) typeLabel = 'static';
                else if (m['static'] && !m['primary']) typeLabel = '<span class="muted">static, secondary</span>';
                else if (m['primary']) typeLabel = '<span class="state-dyn">dynamic</span>';
                else typeLabel = '<span class="state-dyn">dynamic, secondary</span>';

                var timeoutStr = m['static'] ? '<span class="muted">none</span>' : formatSeconds(m.remaining);
                var actions = '';
                // an MMDVMClient mapping belongs to one connection: "mmdvmclient2" names it
                var proto = m.protocol;
                if (m.protocol === 'mmdvmclient' && m.client > 1) proto = 'mmdvmclient' + parseInt(m.client, 10);
                if (!m['static']) {
                    actions += '<button class="btn small danger" onclick="URFAdmin.removeTG(' + jsArg(proto) + ',' + parseInt(m.tg, 10) + ')">Remove</button> ';
                }
                if (m.protocol === 'mmdvmclient' && !m['static']) {
                    actions += '<button class="btn small" onclick="URFAdmin.doKerchunk(' + parseInt(m.tg, 10) + ',' + parseInt(m.client || 1, 10) + ')" title="Send kerchunk to the master">Kerchunk</button>';
                }
                var dirStr = m['primary'] ? 'TX/RX' : 'RX';
                append(body,
                    '<tr>' +
                    '<td>' + (m.client_name ? esc(m.client_name) + ' <span class="muted">' + esc(m.network || '') + '</span>'
                        : esc({ mmdvmclient: 'MMDVMClient', svxreflector: 'SvxReflector', svx: 'SVX' }[m.protocol] || pluginProtoName(m.protocol) || m.protocol)) + '</td>' +
                    '<td>' + esc(m.tg) + '</td>' +
                    '<td>' + esc(m.module) + '</td>' +
                    '<td>' + esc(m.ts || '-') + '</td>' +
                    '<td>' + typeLabel + '</td>' +
                    '<td>' + dirStr + '</td>' +
                    '<td class="nw">' + timeoutStr + '</td>' +
                    '<td class="nw">' + actions + '</td>' +
                    '</tr>'
                );
            });
        }
        if (resp.mappings && resp.mappings.length === 0) {
            append(body, '<tr class="empty"><td colspan="8">No TG mappings configured</td></tr>');
        }
    });
}

function addTG() {
    var data = {
        protocol: val('add-protocol'),
        tg: parseInt(val('add-tg'), 10),
        module: val('add-module'),
        ttl: parseInt(val('add-ttl'), 10) || 900
    };
    var ts = parseInt(val('add-ts'), 10);
    if (ts) data.ts = ts;
    adminPost('tg_add', data, function (resp) {
        showAlert(resp);
        if (resp.status === 'ok') refreshTGList();
    });
}

function removeTG(protocol, tg) {
    adminPost('tg_remove', { protocol: protocol, tg: tg }, function (resp) {
        showAlert(resp);
        if (resp.status === 'ok') refreshTGList();
    });
}

function doKerchunk(tg, client) {
    adminPost('kerchunk', { tg: tg, client: client || 1 }, function (resp) {
        showAlert(resp);
        if (resp.status === 'ok') refreshTGList();
    });
}

function doReconnect(protocol, client) {
    var data = { protocol: protocol };
    if (client) data.client = client;
    adminPost('reconnect', data, function (resp) { showAlert(resp); });
}

function refreshDcsMapList() {
    // aggregate all D-Star client mappings (DCS, DExtra, DPlus)
    var allMappings = [], pending = 3;
    function renderAll() {
        if (--pending > 0) return;
        var body = tbody('dcs-map-table-body');
        allMappings.forEach(function (m) {
            var connLabel = m.connected ? '<span class="state-ok">connected</span>' : '<span class="state-bad">disconnected</span>';
            append(body,
                '<tr>' +
                '<td>' + esc(m.proto) + '</td>' +
                '<td>' + esc(m.host) + ':' + esc(m.port) + '</td>' +
                '<td>' + esc(m.remote_module) + '</td>' +
                '<td>' + esc(m.local_module) + '</td>' +
                '<td>' + connLabel + '</td>' +
                '<td><button class="btn small danger" onclick="URFAdmin.removeDstarMap(' + jsArg(m.proto_key) + ',' + jsArg(m.local_module) + ')">Remove</button></td>' +
                '</tr>'
            );
        });
        if (allMappings.length === 0) append(body, '<tr class="empty"><td colspan="6">No D-Star client mappings configured</td></tr>');
    }
    [
        { cmd: 'dcs_map_list', proto: 'DCS', key: 'dcs' },
        { cmd: 'dextra_map_list', proto: 'DExtra', key: 'dextra' },
        { cmd: 'dplus_map_list', proto: 'DPlus', key: 'dplus' }
    ].forEach(function (p) {
        adminPost(p.cmd, {}, function (resp) {
            if (resp.status === 'ok' && resp.mappings) {
                resp.mappings.forEach(function (m) { m.proto = p.proto; m.proto_key = p.key; allMappings.push(m); });
            }
            renderAll();
        });
    });
}

var portDefaults = { dcs: 30051, dextra: 30001, dplus: 20001 };

function addDcsMap() {
    var proto = val('dcs-proto');
    var data = {
        host: val('dcs-host'),
        port: parseInt(val('dcs-port'), 10) || portDefaults[proto] || 30051,
        remote_module: val('dcs-remote-mod'),
        local_module: val('dcs-local-mod')
    };
    adminPost(proto + '_map_add', data, function (resp) {
        showAlert(resp);
        if (resp.status === 'ok') refreshDcsMapList();
    });
}

function removeDstarMap(protoKey, localMod) {
    if (['dcs', 'dextra', 'dplus'].indexOf(protoKey) < 0) return;
    adminPost(protoKey + '_map_remove', { local_module: localMod }, function (resp) {
        showAlert(resp);
        if (resp.status === 'ok') refreshDcsMapList();
    });
}

function refreshYsfMapList() {
    adminPost('ysf_map_list', {}, function (resp) {
        var body = tbody('ysf-map-table-body');
        if (resp.status === 'ok' && resp.mappings) {
            resp.mappings.forEach(function (m) {
                var connLabel = m.connected ? '<span class="state-ok">connected</span>' : '<span class="state-bad">disconnected</span>';
                append(body,
                    '<tr>' +
                    '<td>' + esc(m.host) + ':' + esc(m.port) + '</td>' +
                    '<td>' + esc(m.local_module) + '</td>' +
                    '<td>' + esc(m.dgid > 0 ? m.dgid : '-') + '</td>' +
                    '<td>' + connLabel + '</td>' +
                    '<td><button class="btn small danger" onclick="URFAdmin.removeYsfMap(' + jsArg(m.local_module) + ')">Remove</button></td>' +
                    '</tr>'
                );
            });
        }
        if (!resp.mappings || resp.mappings.length === 0) append(body, '<tr class="empty"><td colspan="5">No YSF mappings configured</td></tr>');
    });
}

function addYsfMap() {
    var data = {
        host: val('ysf-host'),
        port: parseInt(val('ysf-port'), 10) || 42000,
        local_module: val('ysf-local-mod'),
        dgid: parseInt(val('ysf-dgid'), 10) || 0
    };
    adminPost('ysf_map_add', data, function (resp) {
        showAlert(resp);
        if (resp.status === 'ok') refreshYsfMapList();
    });
}

function removeYsfMap(localMod) {
    adminPost('ysf_map_remove', { local_module: localMod }, function (resp) {
        showAlert(resp);
        if (resp.status === 'ok') refreshYsfMapList();
    });
}

function refreshSvxsUserList() {
    adminPost('svxs_user_list', {}, function (resp) {
        var body = tbody('svxs-user-table-body');
        if (resp.status === 'ok' && resp.users) {
            resp.users.forEach(function (u) {
                append(body,
                    '<tr>' +
                    '<td>' + esc(u) + dbTag(resp.sources && resp.sources[u]) + '</td>' +
                    '<td><button class="btn small danger" onclick="URFAdmin.removeSvxsUser(' + jsArg(u) + ')">Remove</button></td>' +
                    '</tr>'
                );
            });
        }
        if (!resp.users || resp.users.length === 0) append(body, '<tr class="empty"><td colspan="2">No SVX users configured</td></tr>');
    });
}

function addSvxsUser() {
    adminPost('svxs_user_add', { callsign: val('svxs-callsign'), password: val('svxs-password') }, function (resp) {
        showAlert(resp);
        if (resp.status === 'ok') {
            setVal('svxs-callsign', '');
            setVal('svxs-password', '');
        }
        refreshSvxsUserList();	// also a change urfd.ini did not take, which still holds until a restart
    });
}

function removeSvxsUser(callsign) {
    adminPost('svxs_user_remove', { callsign: callsign }, function (resp) {
        showAlert(resp);
        refreshSvxsUserList();
    });
}

function refreshMmdvmUserList() {
    adminPost('mmdvm_user_list', {}, function (resp) {
        var body = tbody('mmdvm-user-table-body');
        if (resp.status === 'ok' && resp.users) {
            resp.users.forEach(function (u) {
                append(body,
                    '<tr>' +
                    '<td>' + esc(u.dmrid) + dbTag(u.source) + '</td>' +
                    '<td>' + esc(u.callsign) + '</td>' +
                    '<td><button class="btn small danger" onclick="URFAdmin.removeMmdvmUser(' + parseInt(u.dmrid, 10) + ')">Remove</button></td>' +
                    '</tr>'
                );
            });
        }
        if (!resp.users || resp.users.length === 0) append(body, '<tr class="empty"><td colspan="3">No MMDVM users configured</td></tr>');
    });
}

function addMmdvmUser() {
    var id = val('mmdvm-user-id').trim();
    var pw = val('mmdvm-user-pw').trim();
    if (!id) return;
    var data = { password: pw };
    if (/^\d+$/.test(id)) data.dmrid = parseInt(id, 10);
    else data.callsign = id;
    adminPost('mmdvm_user_add', data, function (resp) {
        showAlert(resp, 'mmdvm-user-alerts');
        if (resp.status === 'ok') {
            setVal('mmdvm-user-id', '');
            setVal('mmdvm-user-pw', '');
        }
        refreshMmdvmUserList();	// also a change urfd.ini did not take, which still holds until a restart
    });
}

function removeMmdvmUser(dmrid) {
    adminPost('mmdvm_user_remove', { dmrid: dmrid }, function (resp) {
        showAlert(resp, 'mmdvm-user-alerts');
        refreshMmdvmUserList();
    });
}

function refreshMmdvmPeerList() {
    // the modules of each timeslot (several with static talkgroups, urfd 4.41.0)
    // the dynamic module with the minutes until it expires (urfd 4.42.0)
    var peerSlots = function (p) {
        var slot = function (mods, ts, key) {
            var dyn = p[key + '_dynamic'], left = p[key + '_left'];
            return mods.split('').map(function (m) {
                if (m !== dyn || typeof left !== 'number') return m;
                return m + ' (' + Math.ceil(left / 60) + ' min)';
            }).join(' ') + ' ' + ts;
        };
        var out = [];
        if (p.ts1) out.push(slot(p.ts1, 'TS1', 'ts1'));
        if (p.ts2) out.push(slot(p.ts2, 'TS2', 'ts2'));
        if (out.length) return out.join(', ');
        return p.module && p.module !== ' ' ? p.module : '';
    };
    adminPost('mmdvm_peer_list', {}, function (resp) {
        var body = tbody('mmdvm-peers-table-body');
        if (resp.status === 'ok' && resp.peers && resp.peers.length > 0) {
            resp.peers.forEach(function (p) {
                var info = p.peer_info || {};
                var rx = info.rxFreq ? (info.rxFreq / 1e6).toFixed(4) : '';
                var tx = info.txFreq ? (info.txFreq / 1e6).toFixed(4) : '';
                var freq = (rx && tx) ? rx + ' / ' + tx : (rx || tx || '');
                var since = p.connected_since ? new Date(p.connected_since * 1000).toLocaleString() : '';
                append(body,
                    '<tr>' +
                    '<td>' + esc((p.callsign || '').trim()) + '</td>' +
                    '<td>' + esc(info.dmrid || '') + '</td>' +
                    '<td>' + esc(freq) + '</td>' +
                    '<td>' + esc(info.location || '') + '</td>' +
                    '<td>' + esc([info.packageId, info.softwareId].filter(Boolean).join(' / ')) + '</td>' +
                    '<td>' + esc(peerSlots(p)) + '</td>' +
                    '<td>' + esc(since) + '</td>' +
                    '</tr>'
                );
            });
        } else {
            append(body, '<tr class="empty"><td colspan="7">No MMDVM nodes connected</td></tr>');
        }
    });
}

function refreshSvxsPeerList() {
    adminPost('svxs_peer_list', {}, function (resp) {
        var body = tbody('svxs-peers-table-body');
        if (resp.status === 'ok' && resp.peers) {
            resp.peers.forEach(function (p) {
                var tgs = (p.subscribed_tgs && p.subscribed_tgs.length) ? p.subscribed_tgs.join(', ') : '-';
                if (p.monitored_tgs && p.monitored_tgs.length) tgs += ' (monitor ' + p.monitored_tgs.join(', ') + ')';
                var since = p.connected_since ? new Date(p.connected_since * 1000).toLocaleString() : '';
                append(body,
                    '<tr>' +
                    '<td>' + esc((p.callsign || '').trim()) + '</td>' +
                    '<td>' + esc(tgs) + '</td>' +
                    '<td>' + esc((p.node_info && p.node_info.software) ? p.node_info.software : '') + '</td>' +
                    '<td>' + esc(p.udp_discovered ? 'Yes' : 'No') + '</td>' +
                    '<td>' + esc(since) + '</td>' +
                    '</tr>'
                );
            });
        }
        if (!resp.peers || resp.peers.length === 0) append(body, '<tr class="empty"><td colspan="5">No SVX nodes connected</td></tr>');
    });
}

function doToggleBlock(action, a, b) {
    if (!a) a = val('block-proto-a');
    if (!b) b = val('block-proto-b');
    if (!a || !b || a === b) { showAlert({ status: 'error', message: 'Pick two different protocols to block or unblock.' }); return; }
    if (action !== 'block' && action !== 'unblock') return;
    adminPost(action, { a: a, b: b }, function (resp) {
        showAlert(resp);
        refreshStatus();
    });
}

function doBlockReset() {
    adminPost('block_reset', {}, function (resp) {
        showAlert(resp);
        refreshStatus();
    });
}

function doClearUsers() {
    adminPost('clear_users', {}, function (resp) { showAlert(resp); });
}

// the log: urfd keeps its last 2000 lines; after the first call only the new ones are fetched
var LOG_KEEP = 2000;
var logLines = [], logSeq = 0, logStart = 0;

function refreshLog() {
    var args = { lines: LOG_KEEP };
    if (logSeq) args.since = logSeq;
    adminPost('log', args, function (resp) {
        if (resp.status !== 'ok' || !resp.lines) return;
        var fresh = resp.seq - logSeq;    // lines written since the last answer
        if (!logSeq || resp.start !== logStart || fresh > resp.lines.length) {
            // the first answer, urfd started again, or more new lines than it keeps: what it has
            logLines = resp.lines.map(logEntry);
        } else if (fresh > 0) {
            // only the ones not appended yet (two answers to the same since)
            logLines = logLines.concat(resp.lines.slice(-fresh).map(logEntry));
        } else return;
        if (logLines.length > LOG_KEEP) logLines = logLines.slice(-LOG_KEEP);
        logSeq = resp.seq;
        logStart = resp.start;
        renderLog();
    });
}

// the kinds of lines, the first that fits: from the words of urfd's messages (a line whose
// message changes falls back to none)
var LOG_KINDS = [
    { k: 'deny',   label: 'Refused',   re: /(Gatekeeper blocking|[Dd]enied|[Rr]ejected|[Rr]efusing|authentication failed|wrong password|not allowed|invalid callsign|illegal argument)/ },
    { k: 'err',    label: 'Errors',    re: /\b(ERROR|[Ee]rror|[Ff]ailed|[Cc]annot|[Cc]an't|unsuccessful|[Rr]efused)\b/ },
    { k: 'warn',   label: 'Warnings',  re: /\b(WARNING|[Ww]arning|timeout)\b/ },
    { k: 'join',   label: 'Logins',    re: /(New client|added with protocol|: login |logged in|Client: connected to|SvxReflector: TCP connected|interlink from|\blinked to\b|to link on module)/ },
    { k: 'leave',  label: 'Logouts',   re: /(removed with protocol|[Dd]isconnect|\bunlinked\b|logged out|\blogout\b)/ },
    { k: 'stream', label: 'Transmissions', re: /(Opening stream|Closing stream|stream opened|talker (start|stop)\b|: talker [A-Z0-9])/ },
    { k: 'admin',  label: 'Admin',     re: /\bAdmin:/ }
];
var logFilter = '';    // a kind to show alone, '' for all

// a callsign as stations have them: a prefix with a digit, letters after it
var LOG_CALLSIGN = /\b([A-Z0-9]{1,3}[0-9][A-Z]{1,4})\b/g;

function logEntry(l) {
    var m = /^(\d\d:\d\d:\d\d )(.*)$/.exec(l);
    var e = { time: m ? m[1] : '', text: m ? m[2] : l, kind: '' };
    for (var i = 0; i < LOG_KINDS.length; i++)
        if (LOG_KINDS[i].re.test(e.text)) { e.kind = LOG_KINDS[i].k; break; }
    return e;
}

function setLogFilter(kind) {
    logFilter = logFilter === kind ? '' : kind;
    renderLog();
}

// the legend: a kind's color, how many of the lines searched it has, a click shows it alone;
// built once, then only its numbers and state change (a focused chip stays)
function renderLogLegend(counts) {
    var box = q('log-legend');
    if (!box) return;
    if (!box.children.length)
        box.innerHTML = LOG_KINDS.map(function (d) {
            return '<button type="button" class="lg lg-' + d.k + '" data-kind="' + d.k + '" onclick="URFAdmin.setLogFilter(' + jsArg(d.k) + ')">' +
                esc(d.label) + ' <span></span></button>';
        }).join('');
    Array.prototype.forEach.call(box.children, function (b) {
        var k = b.dataset.kind;
        b.classList.toggle('on', logFilter === k);
        b.setAttribute('aria-pressed', logFilter === k);
        b.lastChild.textContent = counts[k] || 0;
    });
}

// the lines of the kind chosen with the search text, colored by kind, the text found marked;
// the view stays at the end while it is there
function renderLog() {
    var pre = q('log-output');
    if (!pre) return;
    var atEnd = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 24;
    var term = val('log-search').trim().toLowerCase();
    var html = [], counts = {};
    logLines.forEach(function (e) {
        if (term && e.text.toLowerCase().indexOf(term) < 0) return;
        if (e.kind) counts[e.kind] = (counts[e.kind] || 0) + 1;
        if (logFilter && e.kind !== logFilter) return;
        // the text found marked: split on it before escaping, so no entity is cut
        var body = '';
        if (term) {
            var low = e.text.toLowerCase(), at = 0, hit;
            while ((hit = low.indexOf(term, at)) >= 0) {
                body += esc(e.text.slice(at, hit)) + '<mark>' + esc(e.text.slice(hit, hit + term.length)) + '</mark>';
                at = hit + term.length;
            }
            body += esc(e.text.slice(at));
        } else body = esc(e.text);
        // callsigns of logins and transmissions bold, not while searching (the text found is marked)
        if (!term && (e.kind === 'join' || e.kind === 'stream')) body = body.replace(LOG_CALLSIGN, '<b>$1</b>');
        html.push('<span' + (e.kind ? ' class="k-' + e.kind + '"' : '') + '><span class="t">' + esc(e.time) + '</span>' + body + '</span>');
    });
    renderLogLegend(counts);
    pre.innerHTML = html.length ? html.join('\n') : '<span class="t">' + (term || logFilter ? 'No line with that' : 'No lines yet') + '</span>';
    if (atEnd) pre.scrollTop = pre.scrollHeight;
}

function refreshStatus() {
    adminPost('status', {}, function (resp) {
        if (resp.status !== 'ok') return;
        q('status-reflector').textContent = resp.reflector || '?';
        var v = URF.state.info && URF.state.info.version;
        q('status-version').textContent = v || resp.version || '?';
        // Populate module dropdowns from available modules
        if (resp.modules) {
            // a string of letters ("ADMSZ"), or a list of them
            var mods = Array.prototype.slice.call(resp.modules).map(function (m) { return [m, m]; });
            fillSelect('add-module', mods);
            fillSelect('dcs-local-mod', mods);
            fillSelect('ysf-local-mod', mods);
        }
        // Show/hide protocol options based on what's active
        var protos = [];
        // one entry per MMDVMClient connection when there are several
        var clis = resp.mmdvm_clients || [];
        if (clis.length > 1) {
            clis.forEach(function (c) { protos.push(['mmdvmclient' + (c.client > 1 ? parseInt(c.client, 10) : ''), c.name + ' (' + c.network + ')']); });
        } else if (resp.mmdvm_active) protos.push(['mmdvmclient', 'MMDVMClient']);
        if (resp.svx_active) protos.push(['svxreflector', 'SvxReflector']);
        if (resp.svxs_active) protos.push(['svx', 'SVX']);
        if (!resp.mmdvm_active && !resp.svx_active && !resp.svxs_active) protos.push(['', 'No TG protocol active']);
        fillSelect('add-protocol', protos);
        syncTimeslot();
        // Reconnect buttons
        var cliBtns = q('mmdvm-reconnect-list');
        cliBtns.innerHTML = '';
        if (clis.length > 1) {
            display('btn-reconnect-mmdvm', false);
            clis.forEach(function (c) {
                append(cliBtns, '<button class="btn" onclick="URFAdmin.doReconnect(\'mmdvmclient\',' + parseInt(c.client, 10) + ')" title="' + esc(c.network) + (c.connected ? '' : ', not connected') + '">Reconnect ' + esc(c.name) + '</button> ');
            });
        } else display('btn-reconnect-mmdvm', !!resp.mmdvm_active);
        display('btn-reconnect-svx', !!resp.svx_active);
        display('btn-reconnect-dcsclient', !!resp.dcsclient_active);
        display('btn-reconnect-dextraclient', !!resp.dextraclient_active);
        display('btn-reconnect-dplusclient', !!resp.dplusclient_active);
        display('dcs-mapping-section', resp.dcsclient_active || resp.dextraclient_active || resp.dplusclient_active);
        display('btn-reconnect-ysfclient', !!resp.ysfclient_active);
        display('ysf-mapping-section', !!resp.ysfclient_active);
        display('svxs-user-section', !!resp.svxs_active);
        display('svxs-peers-section', !!resp.svxs_active);
        if (resp.svxs_active) refreshSvxsPeerList();
        pluginNames = Object.create(null);
        (resp.plugins || []).forEach(function (p) { pluginNames[String(p.name).toLowerCase()] = p.name; });
        renderPluginSections(resp.plugins);
        display('mmdvm-user-section', !!resp.mmdvm_server_active);
        display('mmdvm-peers-section', !!resp.mmdvm_server_active);
        if (resp.mmdvm_server_active) { refreshMmdvmUserList(); refreshMmdvmPeerList(); }

        syncIndex();

        // Block rules — collect bidirectional pairs
        var blockedPairs = {};  // "A|B" (sorted) -> true
        if (resp.blocks && resp.blocks.length > 0) {
            resp.blocks.forEach(function (b) {
                if (b.from === b.to) return;
                blockedPairs[[b.from, b.to].sort().join('|')] = true;
            });
            var html = '';
            Object.keys(blockedPairs).forEach(function (k) {
                var parts = k.split('|');
                html += '<button type="button" class="btn small danger" onclick="URFAdmin.doToggleBlock(\'unblock\',' + jsArg(parts[0]) + ',' + jsArg(parts[1]) + ')" title="Unblock">'
                    + esc(parts[0]) + ' &#8596; ' + esc(parts[1]) + ' &#10005;</button>';
            });
            q('block-rules').innerHTML = html;
        } else {
            q('block-rules').innerHTML = '<span class="muted">No protocol pair is blocked.</span>';
        }

        // Populate protocol dropdowns from active protocols
        if (resp.active_protocols) {
            var list = resp.active_protocols.slice().sort().map(function (p) { return [p, p]; });
            fillSelect('block-proto-a', list);
            fillSelect('block-proto-b', list);
        }
    });
}

function refreshTCStats() {
    adminPost('tc_stats', {}, function (resp) {
        var body = tbody('tc-table-body');
        if (resp.status === 'ok' && resp.modules) {
            var codecNames = { 0: '-', 1: 'D-Star', 2: 'DMR', 3: 'Codec2/1600', 4: 'Codec2/3200', 5: 'P25', 6: 'USRP/PCM', 7: 'SVX/OPUS' };
            resp.modules.forEach(function (m) {
                var connLabel = m.connected ? '<span class="state-ok">connected</span>' : '<span class="state-bad">disconnected</span>';
                var streamLabel = m.streaming ? '<span class="txtag">TX</span> ' + esc(m.user || '?') : '<span class="muted">idle</span>';
                var codec = codecNames[m.codec_in] || '-';
                var rtt = '-';
                var packets = m.total_packets || 0;
                var mismatches = m.mismatch_count || 0;
                if (!m.connected) {
                    codec = '-'; packets = '-'; mismatches = '-';
                } else if (m.rt_count > 0 && m.rt_min_ms >= 0) {
                    rtt = m.rt_min_ms + ' / ' + m.rt_avg_ms + ' / ' + m.rt_max_ms + ' ms';
                }
                append(body,
                    '<tr>' +
                    '<td>' + esc(m.module) + '</td>' +
                    '<td>' + connLabel + '</td>' +
                    '<td>' + streamLabel + '</td>' +
                    '<td>' + esc(codec) + '</td>' +
                    '<td>' + esc(packets) + '</td>' +
                    '<td>' + esc(mismatches) + '</td>' +
                    '<td>' + esc(rtt) + '</td>' +
                    '</tr>'
                );
            });
        }
        if (!resp.modules || resp.modules.length === 0) append(body, '<tr class="empty"><td colspan="7">No transcoded modules</td></tr>');
    });
}

// the sections of urfd's plugins, drawn from the description each plugin gives
// in the status (plugins[].ui, see docs/PLUGINS.md); nothing here knows a plugin
var pluginUi = {};      // section element id -> {plugin, section}
var pluginUiKey = '';   // what is drawn, so it is drawn again only after a change

function pluginSlug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-'); }

function renderPluginSections(plugins) {
    var active = (plugins || []).filter(function (p) { return p.active && Array.isArray(p.ui) && p.ui.length; });
    var key = JSON.stringify(active.map(function (p) { return [p.name, p.ui]; }));
    if (key === pluginUiKey) return;
    pluginUiKey = key;
    pluginUi = {};
    var nav = q('plugin-nav'), box = q('plugin-sections');
    nav.innerHTML = ''; box.innerHTML = '';
    active.forEach(function (p) {
        p.ui.forEach(function (sec) {
            var id = 'plugin-' + pluginSlug(p.name) + '-' + pluginSlug(sec.id || '');
            var title = sec.title || p.name;
            var cols = Array.isArray(sec.columns) ? sec.columns : [];
            var ncol = cols.length + (sec.remove ? 1 : 0);
            pluginUi[id] = { plugin: p.name, section: sec };
            append(nav, '<a href="#' + id + '">' + esc(title) + '</a>');
            var html = '<section class="admin-sec" id="' + id + '">' +
                '<header><h2>' + esc(title) + '</h2>' + (sec.list ? '<button class="btn small quiet" data-plugin-refresh="' + id + '">Refresh</button>' : '') + '</header>';
            if (sec.form && Array.isArray(sec.form.fields)) {
                html += '<form class="form-row" data-plugin-form="' + id + '">';
                sec.form.fields.forEach(function (f) {
                    html += '<label>' + esc(f.label || f.name) +
                        ' <input type="' + (f.type === 'password' ? 'password' : 'text') + '" class="field w-' + (f.width === 'm' ? 'm' : 's') + '" name="' + esc(f.name) + '"' +
                        (f.placeholder ? ' placeholder="' + esc(f.placeholder) + '"' : '') + (f.required ? ' required' : '') + '></label>';
                });
                html += '<button type="submit" class="btn primary">' + esc(sec.form.submit || 'Add') + '</button></form>';
            }
            if (sec.list) {
                html += '<div class="scroll"><table class="t' + (ncol <= 3 ? ' narrow' : '') + '"><thead><tr>' +
                    cols.map(function (c) { return '<th>' + esc(c.label || c.key) + '</th>'; }).join('') + (sec.remove ? '<th></th>' : '') +
                    '</tr></thead><tbody><tr class="empty"><td colspan="' + ncol + '">Loading</td></tr></tbody></table></div>';
            }
            append(box, html + '</section>');
        });
    });
    refreshPluginSections();
    syncIndex();
}

function pluginCell(c, row) {
    var v = row[c.key];
    if (c.format === 'list') v = (Array.isArray(v) && v.length) ? v.join(', ') : '';
    else if (c.format === 'time') v = v ? new Date(v * 1000).toLocaleString() : '';
    else if (c.format === 'bool') v = v ? 'yes' : 'no';
    var html = (v === undefined || v === null || v === '') ? '-' : esc(v);
    if (c.source) html += dbTag(row[c.source]);
    return '<td>' + html + '</td>';
}

function refreshPluginSection(id) {
    var ui = pluginUi[id];
    if (!ui || !ui.section.list) return;
    var sec = ui.section, cols = Array.isArray(sec.columns) ? sec.columns : [];
    pluginPost(ui.plugin, sec.list.command, {}, function (resp) {
        var sect = q(id); if (!sect) return;
        var body = sect.querySelector('tbody');
        body.innerHTML = '';
        var rows = (resp.status === 'ok' && Array.isArray(resp[sec.list.rows])) ? resp[sec.list.rows] : [];
        rows.forEach(function (row) {
            var tr = '<tr>' + cols.map(function (c) { return pluginCell(c, row); }).join('');
            if (sec.remove)
                tr += '<td><button class="btn small danger" data-plugin-remove="' + id + '" data-value="' + esc(row[sec.remove.key]) + '">Remove</button></td>';
            append(body, tr + '</tr>');
        });
        if (!rows.length)
            append(body, '<tr class="empty"><td colspan="' + (cols.length + (sec.remove ? 1 : 0)) + '">' + esc(sec.list.empty || 'Nothing to show') + '</td></tr>');
    });
}

function refreshPluginSections() { Object.keys(pluginUi).forEach(refreshPluginSection); }

function dbTag(source) {
    // users from the credential database get a tag, those from urfd.ini none
    return source === 'db' ? ' <span class="muted">(database)</span>' : '';
}

function refreshCredentials() {
    adminPost('credentials_status', {}, function (resp) {
        var body = tbody('cred-table-body');
        if (resp.status !== 'ok') {
            append(body, '<tr class="empty"><td colspan="2">' + esc(resp.message || 'No answer') + '</td></tr>');
            return;
        }
        if (resp.backend === 'ini') {
            append(body, '<tr class="empty"><td colspan="2">No database: the logins come from urfd.ini only ([Credentials] Backend = ini)</td></tr>');
            display('btn-cred-flush', false);
            return;
        }
        [
            ['Backend', esc(resp.backend)],
            ['Database', resp.connected ? '<span class="state-ok">connected</span>' : '<span class="state-bad">not connected</span>'],
            ['Logins in the cache', esc(resp.cached)],
            ['Cache hits / misses', esc(resp.hits) + ' / ' + esc(resp.misses)],
            ['Database errors', esc(resp.errors)]
        ].forEach(function (r) { append(body, '<tr><th scope="row">' + r[0] + '</th><td>' + r[1] + '</td></tr>'); });
        display('btn-cred-flush', true);
    });
}

function doCredentialsFlush() {
    adminPost('credentials_flush', {}, function (resp) {
        showAlert(resp, 'cred-alerts');
        refreshCredentials();
    });
}

// the index marks the section in view: the last one whose top has passed a quarter of the window
function markIndex() {
    var links = Array.prototype.filter.call(document.querySelectorAll('.admin-index a[href^="#"]'), function (a) { return a.style.display !== 'none'; });
    var cur = null, line = window.innerHeight / 4;
    links.forEach(function (a) {
        var sec = document.getElementById(a.getAttribute('href').slice(1));
        if (sec && sec.getBoundingClientRect().top <= line) cur = a;
    });
    if (!cur && links.length) cur = links[0];
    links.forEach(function (a) { if (a === cur) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); });
}
window.addEventListener('scroll', function () { if (mounted) markIndex(); }, { passive: true });

// the index lists only the sections the running protocols use
function syncIndex() {
    document.querySelectorAll('.admin-index a[href^="#"]').forEach(function (a) {
        var sec = document.getElementById(a.getAttribute('href').slice(1));
        a.style.display = (sec && sec.style.display !== 'none') ? '' : 'none';
    });    markIndex();
}

function showAlert(resp, target) {
    var box = q(target || 'admin-alerts');
    if (!box) return;
    var cls = resp.status === 'ok' ? 'ok' : 'bad';
    box.innerHTML = '<div class="alert ' + cls + '" role="status"><span>' + esc(resp.message || resp.status) + '</span>' +
        '<button type="button" class="close" aria-label="Dismiss" onclick="this.parentNode.remove()">&times;</button></div>';
}

function formatSeconds(s) {
    if (s < 0) return '<span class="muted">none</span>';
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

// the timeslot belongs to MMDVMClient talkgroups only
function syncTimeslot() { display('ts-group', String(val('add-protocol')).indexOf('mmdvmclient') === 0); }

var MARKUP = '' +
'<div id="admin-login" style="display:none;">' +
'    <form class="login-card" id="login-form">' +
'        <div><h1>Admin</h1><p class="lede">Sign in with your administrator account. The dashboard keeps no copy of them.</p></div>' +
'        <div id="login-error" class="alert bad" role="alert" style="display:none;"></div>' +
'        <label>User <input type="text" class="field" id="admin-user" autocomplete="username" autocapitalize="off" spellcheck="false"></label>' +
'        <label>Password <input type="password" class="field" id="admin-password" autocomplete="current-password" required></label>' +
'        <button type="submit" class="btn primary">Sign in</button>' +
'    </form>' +
'</div>' +
'<div id="admin-content" style="display:none;">' +
'    <div class="tbl-head" style="margin-bottom:1.5rem">' +
'        <div><h1>Reflector admin</h1><p class="lede"><span id="status-reflector">Connecting</span> · URFD <span id="status-version">—</span></p></div>' +
'        <button class="btn quiet" onclick="URFAdmin.doLogout()">Sign out</button>' +
'    </div>' +
'    <div id="admin-alerts" style="margin-bottom:1rem"></div>' +
'    <div class="admin">' +
'        <nav class="admin-index" aria-label="Admin sections">' +
'            <button type="button" class="btn quiet" data-jump="audio" data-section="sec-fm">FM priority</button>' +
'            <button type="button" class="btn quiet" data-jump="modules" data-section="sec-return">YSF auto-return</button>' +
'            <button type="button" class="btn quiet" data-jump="gps" data-section="sec-aprs">GPS / APRS</button>' +
'            <a href="#sec-tg">Talkgroups</a>' +
'            <a href="#dcs-mapping-section">D-Star links</a>' +
'            <a href="#ysf-mapping-section">YSF links</a>' +
'            <a href="#svxs-user-section">SVX users</a>' +
'            <a href="#svxs-peers-section">SVX nodes</a>' +
'            <span id="plugin-nav" style="display:contents"></span>' +
'            <a href="#mmdvm-user-section">MMDVM users</a>' +
'            <a href="#mmdvm-peers-section">MMDVM nodes</a>' +
'            <a href="#sec-access">Access lists</a>' +
'            <a href="#sec-cred">Credentials</a>' +
'            <button type="button" class="btn quiet" data-jump="audio" data-section="sec-tc">Transcoder</button>' +
'            <a href="#sec-ctl">Protocol controls</a>' +
'            <a href="#sec-maint">Maintenance</a>' +
'            <a href="#sec-log">Log</a>' +
'        </nav>' +
'        <div class="admin-body">' +
"<style>#yr-list [role=switch]{appearance:none;cursor:pointer;box-sizing:border-box;width:42px;height:24px;margin:0;border:1px solid var(--graphite);border-radius:15px;background:var(--graphite);position:relative;flex-shrink:0}#yr-list [role=switch]:checked{border-color:#087454;background:#087454}#yr-list [role=switch]:before{content:'';position:absolute;left:3px;top:2px;width:18px;height:18px;border-radius:50%;background:white}#yr-list [role=switch]:checked:before{left:19px}#yr-list fieldset:has([role=switch]:checked){outline:2px solid #178362}#yr-list label{min-height:44px!important;cursor:pointer}#yr-list .field{min-height:44px;box-sizing:border-box;font-size:16px}#yr-list input:focus-visible{outline:2px solid var(--ink);outline-offset:3px}@media(forced-colors:active){#yr-list [role=switch]{appearance:auto}#yr-list [role=switch]:before{display:none}}</style>" +
"<section class=\"admin-sec\" id=\"sec-fm\"><header><h2>AllStar FM Priority</h2><button type=\"button\" id=\"fm-reload\" class=\"btn small quiet\">Reload</button></header>\n<p><strong>System-wide.</strong> Give FM a head start by delaying incoming AllStar (USRP) calls before they reach any digital output. Digital-originated calls are unchanged. Changes apply to new calls.</p>\n<form id=\"fm-form\"><fieldset id=\"fm-fields\" disabled style=\"display:grid;gap:.8rem;min-width:0;border:none;margin:0;padding:0\">\n<label style=\"display:flex;align-items:center;gap:.6rem;min-height:44px\"><input type=\"checkbox\" id=\"fm-on\" style=\"width:22px;height:22px\">Enable system-wide FM priority</label>\n<label>Digital delay (20–500 ms)<br><input style=\"min-height:44px;width:8em;max-width:100%\" required type=\"number\" inputmode=\"numeric\" id=\"fm-ms\" min=\"20\" max=\"500\" step=\"1\"></label>\n<div><button class=\"btn\" id=\"fm-save\" type=\"submit\">Save FM priority</button></div></fieldset><p id=\"fm-msg\" role=\"status\"></p></form>\n<div style=\"padding:.9rem;border:1px solid currentColor;border-radius:.6rem;line-height:1.65\"><strong>AllStar input since restart</strong><div id=\"fm-live\"></div><small>Server timing only. This does not confirm which mode a repeater used.</small></div></section>" +
"<section class=\"admin-sec\" id=\"sec-return\"><header><h2>YSF auto-return</h2><button type=\"button\" id=\"yr-reload\" class=\"btn small quiet\">Reload</button></header>" +
"<style>#yr-live{display:grid;gap:.65rem;min-width:0;padding:.85rem;border:1px solid var(--rule);border-radius:6px;background:var(--panel-raised);font-variant-numeric:tabular-nums}#yr-live .yr-top{display:flex;align-items:baseline;flex-wrap:wrap;justify-content:space-between;gap:.35rem 1rem}#yr-live .yr-window,#yr-live .yr-events{max-height:16rem;overflow:auto;min-width:0}#yr-live .yr-events{max-height:8rem}#yr-live .yr-row{display:grid;grid-template-columns:minmax(5.5rem,1fr) minmax(0,2.5fr) minmax(0,1.6fr);gap:.45rem;padding:.48rem .25rem;border-top:1px solid var(--rule);overflow-wrap:anywhere;align-items:center}#yr-live .yr-focus{font-weight:600;border-left:3px solid #179a78;padding-left:.5rem}@media(max-width:700px){#yr-live .yr-row{grid-template-columns:6rem minmax(0,1fr)}#yr-live .yr-row>:last-child{grid-column:2}}</style><div id=\"yr-live\"></div>" +
"<div><strong>All connected YSF gateways</strong> · No registration needed</div>" +
"<div class=\"hint\">New and existing repeaters and hotspots get separate timers when they transmit with a mapped DG-ID. Only that gateway’s transmissions reset its timer. Both modules must be quiet before it moves.</div>" +
"<form id=\"yr-form\" style=\"display:grid;min-width:0;gap:1rem\">" +
"<label style=\"display:grid;gap:.4rem;min-width:0\">Permanent links to exclude · optional<input class=\"field\" style=\"box-sizing:border-box;min-height:44px;font-size:16px;width:100%;min-width:0\" id=\"yr-exclude\" maxlength=\"640\" autocomplete=\"off\" spellcheck=\"false\" placeholder=\"Gateway callsigns, separated by commas\" aria-describedby=\"yr-help\" disabled></label>" +
"<div class=\"hint\" id=\"yr-help\">YSF cannot reliably identify bridges. List any fixed links that must stay put, without the module suffix. Leave blank to include everyone. Exclusions apply to every module.</div>" +
"<div id=\"yr-list\" style=\"display:grid;min-width:0;gap:1rem\"></div>" +
"<div class=\"hint\">This moves the reflector link, not the radio’s DG-ID. Editing a rule clears its timers. Changing exclusions clears all timers.</div>" +
"<div style=\"display:flex;flex-wrap:wrap;align-items:center;gap:.75rem\"><button type=\"submit\" class=\"btn\" id=\"yr-save\" disabled>Save return rules</button><span id=\"yr-msg\" role=\"status\" aria-live=\"polite\"></span></div></form></section>" +
"            <section class=\"admin-sec\" id=\"sec-aprs\">\n                <header><h2>GPS / APRS</h2><button type=\"button\" class=\"btn small quiet\" id=\"gps-refresh\">Refresh</button></header>\n                <div class=\"hint\">APRS · SSID −1</div>\n                <strong id=\"gps-state\" aria-live=\"polite\">Reading monitor…</strong>\n                <div class=\"hint\" id=\"gps-stats\"></div>\n                <form class=\"form-row\" id=\"gps-settings\">\n                    <label>Mode <select class=\"field\" id=\"gps-mode\" disabled><option value=\"monitor\">Monitor (private)</option><option value=\"live\">Live APRS-IS</option><option value=\"off\">Off</option></select></label>\n                    <label style=\"flex:1 1 14rem;min-width:0\">Description<input id=\"gps-description\" class=\"field\" type=\"text\" placeholder=\"Radio network\" autocomplete=\"off\" aria-describedby=\"gps-help gps-count\" disabled></label>\n                    <label style=\"flex:1 1 14rem;min-width:0\">Extra info (optional)<input id=\"gps-info\" class=\"field\" type=\"text\" placeholder=\"example.org\" autocomplete=\"off\" aria-describedby=\"gps-help gps-count\" disabled></label>\n                    <div style=\"flex:1 0 100%;min-width:0;overflow-wrap:anywhere\"><div class=\"hint\" id=\"gps-help\">APRS comment after each station’s position. Up to 43 plain characters including the separator.</div><strong>Preview: </strong><span id=\"gps-preview\"></span><div class=\"hint\" id=\"gps-count\" aria-live=\"polite\"></div></div>\n                    <button class=\"btn primary\" id=\"gps-save\" type=\"submit\" disabled>Save settings</button>\n                </form>\n                <p class=\"hint\" id=\"gps-note\"><strong>Automatic station identity</strong><br>Each transmission uses the radio’s own callsign and fresh GPS fix. No fix, no report. Portable and radio suffixes are replaced with -1.</p>\n                <p class=\"hint\"><strong>Live sends fresh positions to public APRS-IS and map services. Monitor and Off do not publish.</strong> The separate YSF3 gateway is not controlled here.</p>\n                <div id=\"gps-feedback\" role=\"status\"></div>\n            </section>" +
'            <section class="admin-sec" id="sec-tg">' +
'                <header><h2>Talkgroups</h2><button class="btn small quiet" onclick="URFAdmin.refreshTGList()">Refresh</button></header>' +
'                <form class="form-row" data-submit="addTG">' +
'                    <label>Protocol <select class="field w-m" id="add-protocol"><option value="mmdvmclient">MMDVMClient</option><option value="svxreflector">SvxReflector</option></select></label>' +
'                    <label>Talkgroup <input type="number" class="field w-s" id="add-tg" placeholder="26207" required></label>' +
'                    <label>Module <select class="field w-xs" id="add-module" required><option value="">-</option></select></label>' +
'                    <label id="ts-group">Timeslot <select class="field w-xs" id="add-ts"><option value="2">TS2</option><option value="1">TS1</option></select></label>' +
'                    <label>Timeout in s <input type="number" class="field w-s" id="add-ttl" value="900"></label>' +
'                    <button type="submit" class="btn primary">Add talkgroup</button>' +
'                </form>' +
'                <div class="scroll"><table class="t"><thead><tr><th>Protocol</th><th>Talkgroup</th><th>Module</th><th>Timeslot</th><th>Type</th><th>Direction</th><th>Ends in</th><th></th></tr></thead>' +
'                    <tbody id="tg-table-body"><tr class="empty"><td colspan="8">Loading</td></tr></tbody></table></div>' +
'            </section>' +
'            <section class="admin-sec" id="dcs-mapping-section" style="display:none;">' +
'                <header><h2>D-Star links</h2><button class="btn small quiet" onclick="URFAdmin.refreshDcsMapList()">Refresh</button></header>' +
'                <form class="form-row" data-submit="addDcsMap">' +
'                    <label>Protocol <select class="field w-s" id="dcs-proto"><option value="dcs">DCS</option><option value="dextra">DExtra</option><option value="dplus">DPlus</option></select></label>' +
'                    <label>Host <input type="text" class="field w-l" id="dcs-host" placeholder="dcs001.xreflector.net" required></label>' +
'                    <label>Port <input type="number" class="field w-s" id="dcs-port" value="30051"></label>' +
'                    <label>Remote module <select class="field w-xs" id="dcs-remote-mod"></select></label>' +
'                    <label>Local module <select class="field w-xs" id="dcs-local-mod"><option value="">-</option></select></label>' +
'                    <button type="submit" class="btn primary">Connect</button>' +
'                </form>' +
'                <div class="scroll"><table class="t"><thead><tr><th>Protocol</th><th>Reflector</th><th>Remote module</th><th>Local module</th><th>Status</th><th></th></tr></thead>' +
'                    <tbody id="dcs-map-table-body"><tr class="empty"><td colspan="6">Loading</td></tr></tbody></table></div>' +
'            </section>' +
'            <section class="admin-sec" id="ysf-mapping-section" style="display:none;">' +
'                <header><h2>YSF links</h2><button class="btn small quiet" onclick="URFAdmin.refreshYsfMapList()">Refresh</button></header>' +
'                <form class="form-row" data-submit="addYsfMap">' +
'                    <label>Host <input type="text" class="field w-l" id="ysf-host" placeholder="ysf.reflector.net" required></label>' +
'                    <label>Port <input type="number" class="field w-s" id="ysf-port" value="42000"></label>' +
'                    <label>Local module <select class="field w-xs" id="ysf-local-mod"><option value="">-</option></select></label>' +
'                    <label>DG-ID <input type="number" class="field w-xs" id="ysf-dgid" value="0" min="0" max="99"></label>' +
'                    <button type="submit" class="btn primary">Connect</button>' +
'                </form>' +
'                <div class="scroll"><table class="t"><thead><tr><th>Reflector</th><th>Local module</th><th>DG-ID</th><th>Status</th><th></th></tr></thead>' +
'                    <tbody id="ysf-map-table-body"><tr class="empty"><td colspan="5">Loading</td></tr></tbody></table></div>' +
'            </section>' +
'            <section class="admin-sec" id="svxs-user-section" style="display:none;">' +
'                <p class="hint">Temporary login changes only. The protected configuration returns on restart. Removing a login does not disconnect an existing link.</p>' +
'                <header><h2>SVX users</h2><button class="btn small quiet" onclick="URFAdmin.refreshSvxsUserList()">Refresh</button></header>' +
'                <form class="form-row" data-submit="addSvxsUser">' +
'                    <label>Callsign <input type="text" class="field w-s" id="svxs-callsign" placeholder="N0CALL" required></label>' +
'                    <label>Password <input type="password" autocomplete="new-password" spellcheck="false" class="field w-m" id="svxs-password" required></label>' +
'                    <button type="submit" class="btn primary">Add user</button>' +
'                </form>' +
'                <div class="scroll"><table class="t narrow"><thead><tr><th>Callsign</th><th></th></tr></thead>' +
'                    <tbody id="svxs-user-table-body"><tr class="empty"><td colspan="2">Loading</td></tr></tbody></table></div>' +
'            </section>' +
'            <section class="admin-sec" id="svxs-peers-section" style="display:none;">' +
'                <header><h2>SVX nodes</h2><button class="btn small quiet" onclick="URFAdmin.refreshSvxsPeerList()">Refresh</button></header>' +
'                <div class="scroll"><table class="t"><thead><tr><th>Callsign</th><th>Talkgroups</th><th>Software</th><th>UDP</th><th>Connected since</th></tr></thead>' +
'                    <tbody id="svxs-peers-table-body"><tr class="empty"><td colspan="5">Loading</td></tr></tbody></table></div>' +
'            </section>' +
'            <div id="plugin-sections"></div>' +
'            <section class="admin-sec" id="mmdvm-user-section" style="display:none;">' +
'                <p class="hint">Temporary login changes only. The protected configuration returns on restart. Removing a login does not disconnect an existing link.</p>' +
'                <header><h2>MMDVM users</h2><button class="btn small quiet" onclick="URFAdmin.refreshMmdvmUserList()">Refresh</button></header>' +
'                <div id="mmdvm-user-alerts"></div>' +
'                <form class="form-row" data-submit="addMmdvmUser">' +
'                    <label>Callsign or DMR ID <input type="text" class="field w-m" id="mmdvm-user-id" placeholder="N0CALL or 2634000" required></label>' +
'                    <label>Password, optional <input type="password" autocomplete="new-password" spellcheck="false" class="field w-m" id="mmdvm-user-pw"></label>' +
'                    <button type="submit" class="btn primary">Add user</button>' +
'                </form>' +
'                <div class="scroll"><table class="t narrow"><thead><tr><th>DMR ID</th><th>Callsign</th><th></th></tr></thead>' +
'                    <tbody id="mmdvm-user-table-body"><tr class="empty"><td colspan="3">Loading</td></tr></tbody></table></div>' +
'            </section>' +
'            <section class="admin-sec" id="mmdvm-peers-section" style="display:none;">' +
'                <header><h2>MMDVM nodes</h2><button class="btn small quiet" onclick="URFAdmin.refreshMmdvmPeerList()">Refresh</button></header>' +
'                <div class="scroll"><table class="t"><thead><tr><th>Callsign</th><th>DMR ID</th><th>RX / TX in MHz</th><th>Location</th><th>Modem and software</th><th>Modules</th><th>Connected since</th></tr></thead>' +
'                    <tbody id="mmdvm-peers-table-body"><tr class="empty"><td colspan="7">Loading</td></tr></tbody></table></div>' +
'            </section>' +
'            <section class="admin-sec" id="sec-access">' +
'                <header><h2>Access lists</h2></header><div class="ops-stack" id="ops-access"></div>' +
'            </section>' +
'            <section class="admin-sec" id="sec-cred">' +
'                <header><h2>Credential database</h2><button class="btn small quiet" onclick="URFAdmin.refreshCredentials()">Refresh</button></header>' +
'                <div id="cred-alerts"></div>' +
'                <p class="hint">Logins of MMDVM and SVX users (and those of plugins) who are not in urfd.ini. After a change made directly in the database, flush the cache so it counts at the next login; changes made on this page count at once.</p>' +
'                <div class="scroll"><table class="t narrow"><tbody id="cred-table-body"><tr class="empty"><td colspan="2">Loading</td></tr></tbody></table></div>' +
'                <div style="margin-top:0.75rem"><button class="btn" id="btn-cred-flush" onclick="URFAdmin.doCredentialsFlush()" style="display:none;">Flush cache</button></div>' +
'            </section>' +
'            <section class="admin-sec" id="sec-tc">' +
'                <header><h2>Transcoder</h2><button class="btn small quiet" onclick="URFAdmin.refreshTCStats()">Refresh</button></header>' +
'                <div class="scroll"><table class="t"><thead><tr><th>Module</th><th>Connection</th><th>Stream</th><th>Codec</th><th>Packets</th><th>Mismatches</th><th>Round trip min / avg / max</th></tr></thead>' +
'                    <tbody id="tc-table-body"><tr class="empty"><td colspan="7">Loading</td></tr></tbody></table></div>' +
'            </section>' +
'            <section class="admin-sec" id="sec-ctl">' +
'                <header><h2>Protocol controls</h2></header>' +
'                <div class="form-row" style="background:none;border:0;padding:0">' +
'                    <button class="btn" id="btn-reconnect-mmdvm" onclick="URFAdmin.doReconnect(\'mmdvmclient\')">Reconnect MMDVMClient</button>' +
'                    <span id="mmdvm-reconnect-list"></span>' +
'                    <button class="btn" id="btn-reconnect-svx" onclick="URFAdmin.doReconnect(\'svxreflector\')">Reconnect SvxReflector</button>' +
'                    <button class="btn" id="btn-reconnect-dcsclient" onclick="URFAdmin.doReconnect(\'dcsclient\')" style="display:none;">Reconnect DCS client</button>' +
'                    <button class="btn" id="btn-reconnect-dextraclient" onclick="URFAdmin.doReconnect(\'dextraclient\')" style="display:none;">Reconnect DExtra client</button>' +
'                    <button class="btn" id="btn-reconnect-dplusclient" onclick="URFAdmin.doReconnect(\'dplusclient\')" style="display:none;">Reconnect DPlus client</button>' +
'                    <button class="btn" id="btn-reconnect-ysfclient" onclick="URFAdmin.doReconnect(\'ysfclient\')" style="display:none;">Reconnect YSF client</button>' +
'                </div>' +
'                <h3>Blocked protocol pairs</h3>' +
'                <p class="hint">Traffic does not cross between a blocked pair, in either direction.</p>' +
'                <div class="blocks" id="block-rules"></div>' +
'                <div class="form-row">' +
'                    <label>Protocol <select id="block-proto-a" class="field w-m"></select></label>' +
'                    <span aria-hidden="true" style="padding-bottom:0.35rem">&#8596;</span>' +
'                    <label>Protocol <select id="block-proto-b" class="field w-m"></select></label>' +
'                    <button class="btn danger" onclick="URFAdmin.doToggleBlock(\'block\')">Block</button>' +
'                    <button class="btn" onclick="URFAdmin.doToggleBlock(\'unblock\')">Unblock</button>' +
'                    <button class="btn quiet" onclick="URFAdmin.doBlockReset()">Back to urfd.ini</button>' +
'                </div>' +
'            </section>' +
'            <section class="admin-sec" id="sec-maint">' +
'                <header><h2>Maintenance</h2></header>' +
'                <p class="hint">Empties the last heard list for every visitor. It cannot be undone.</p>' +
'                <div><button class="btn danger" onclick="URFAdmin.doClearUsers()">Clear last heard list</button></div>' +
'            </section>' +
'            <section class="admin-sec" id="sec-log">' +
'                <header><h2>Log</h2><input type="search" class="field w-m" id="log-search" placeholder="Search" aria-label="Search the log"><button class="btn small quiet" onclick="URFAdmin.refreshLog()">Refresh</button></header>' +
'                <div class="log-legend" id="log-legend"></div>' +
'                <pre id="log-output" class="log-out"></pre>' +
'            </section>' +
'        </div>' +
'    </div>' +
'</div>';

// what the buttons in the page call
window.URFAdmin = {
    removeTG: removeTG, doKerchunk: doKerchunk, doReconnect: doReconnect, removeDstarMap: removeDstarMap,
    removeYsfMap: removeYsfMap, removeSvxsUser: removeSvxsUser, removeMmdvmUser: removeMmdvmUser,
    doToggleBlock: doToggleBlock, doBlockReset: doBlockReset, doClearUsers: doClearUsers, doLogout: doLogout,
    doCredentialsFlush: doCredentialsFlush, refreshTGList: refreshTGList, refreshDcsMapList: refreshDcsMapList,
    refreshYsfMapList: refreshYsfMapList, refreshSvxsUserList: refreshSvxsUserList, refreshSvxsPeerList: refreshSvxsPeerList,
    refreshMmdvmUserList: refreshMmdvmUserList, refreshMmdvmPeerList: refreshMmdvmPeerList, refreshCredentials: refreshCredentials,
    refreshTCStats: refreshTCStats, refreshLog: refreshLog, setLogFilter: setLogFilter
};
var forms = { addTG: addTG, addDcsMap: addDcsMap, addYsfMap: addYsfMap, addSvxsUser: addSvxsUser, addMmdvmUser: addMmdvmUser };

URF.pages.admin = {
    refresh: false,
    mount: function (el) {
        mounted = true;
        el.innerHTML = MARKUP;opsMount();
        var flags=document.createElement('fieldset');
        flags.style.cssText='flex:1 1 100%;min-width:0;border:0;padding:0;margin:0';
        flags.innerHTML='<legend class="hint">Automatically include in the APRS comment</legend>';
        ['Reflector','Module','Mode','YSF reflector number','Gateway callsign'].forEach(function(name,i){
            var label=document.createElement('label'), box=document.createElement('input');
            label.style.cssText='display:inline-flex;align-items:center;gap:.35rem;padding:.35rem .85rem .35rem 0;cursor:pointer';
            box.type='checkbox';box.disabled=true;box.dataset.labelBit=String(i);
            label.append(box,document.createTextNode(name));flags.append(label);
        });
        var modes=document.createElement('fieldset');modes.style.cssText=flags.style.cssText;
        modes.innerHTML='<legend class="hint">GPS inputs · Enabled modules</legend>';
        ['YSF V/D','D-Star D-PRS','M17 GNSS','DMR embedded GPS'].forEach(function(title,i){
            var label=document.createElement('label'),box=document.createElement('input'),hit=document.createElement('span'),line=document.createElement('span');
            label.style.cssText='display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:.2rem .55rem;align-items:center;cursor:pointer;padding:.5rem 0;border-bottom:1px solid var(--rule)';
            box.type='checkbox';box.disabled=true;box.dataset.gpsSource=gpsSources[i];box.setAttribute('aria-label',title);
            hit.id='gps-hit-'+i;hit.className='hint';line.id='gps-line-'+i;line.style.cssText='grid-column:2 / -1;overflow-wrap:anywhere';
            label.append(box,document.createTextNode(title),hit,line);modes.append(label);
        });
        q('gps-help').parentElement.before(iconPicker(),flags,modes);
        q('gps-settings').previousElementSibling.previousElementSibling.previousElementSibling.id='gps-summary';
        setupGpsLogin();
        q('gps-note').textContent='Only fresh fixes from the transmitting station. DMR requires standard GPS Info in voice bursts, not a separate data message. NXDN and P25 have no supported position input here.';
        q('gps-preview').previousElementSibling.textContent='YSF preview: ';
        q('gps-preview').previousElementSibling.hidden=true;q('gps-preview').hidden=true;
        q('gps-help').textContent='43 characters maximum. N0RPT is an example; the actual incoming gateway is used when known. Long comments shorten automatically without changing your saved text. The YSF number is used only for YSF.';
        const actions=document.createElement('div');actions.id='gps-actions';actions.hidden=true;actions.style.margin='.8rem 0';
        actions.innerHTML='<button type="button" class="btn primary" id="gps-live" style="min-height:44px" disabled>Enable Live APRS-IS</button><button type="button" class="btn danger" id="gps-stop" style="min-height:44px" hidden disabled>Stop uploads</button><div class="hint">Live shares positions publicly. Stop switches to Monitor without saving edits. Counts since service start; submission does not confirm map display.</div>';
        q('gps-settings').before(actions);q('gps-live').onclick=()=>gpsRequest(true,'start');q('gps-stop').onclick=()=>gpsRequest(true,'stop');
        q('gps-settings').addEventListener('submit' ,function(e){e.preventDefault();gpsRequest(true);});
        q('gps-settings').addEventListener('input',function(){gpsDirty=true;q('gps-feedback').textContent='';gpsLocks();});
        q('gps-refresh').addEventListener('click',function(){gpsRequest(false);});

        // remote module letters A to Z
        var s = q('dcs-remote-mod');
        for (var i = 65; i <= 90; i++) { var o = document.createElement('option'); o.value = o.textContent = String.fromCharCode(i); s.appendChild(o); }
        q('login-form').addEventListener('submit', function (e) { e.preventDefault(); doLogin(); });
        el.addEventListener('submit', function (e) {
            var f = e.target;
            if (f.dataset.submit && forms[f.dataset.submit]) { e.preventDefault(); forms[f.dataset.submit](); return; }
            if (f.dataset.pluginForm) {
                e.preventDefault();
                var id = f.dataset.pluginForm, ui = pluginUi[id];
                if (!ui) return;
                var args = {};
                f.querySelectorAll('input[name]').forEach(function (i) { args[i.name] = i.value; });
                pluginPost(ui.plugin, ui.section.form.command, args, function (resp) {
                    showAlert(resp);
                    if (resp.status === 'ok') { f.reset(); refreshPluginSection(id); }
                });
            }
        });
        el.addEventListener('click', function (e) {
            var r = e.target.closest('[data-plugin-refresh]');
            if (r) { refreshPluginSection(r.dataset.pluginRefresh); return; }
            var d = e.target.closest('[data-plugin-remove]');
            if (d) {
                var id = d.dataset.pluginRemove, ui = pluginUi[id];
                if (!ui) return;
                var args = {};
                args[ui.section.remove.arg || ui.section.remove.key] = d.dataset.value;
                pluginPost(ui.plugin, ui.section.remove.command, args, function (resp) {
                    showAlert(resp);
                    if (resp.status === 'ok') refreshPluginSection(id);
                });
            }
        });
        el.addEventListener('input', function (e) { if (e.target.id === 'log-search') renderLog(); });
        el.addEventListener('change', function (e) {
            if (e.target.id === 'add-protocol') syncTimeslot();
            if (e.target.id === 'dcs-proto') setVal('dcs-port', portDefaults[e.target.value] || 30051);
        });
        pluginUi = {}; pluginUiKey = '';
        if (URF.state.connected) resume();
        else showLogin();
    },
    unmount: function () { mounted = false; opsClear(); stopRefresh(); clearGps(); clearReturns(); clearFm(); },
    update: function () {}
};

// a new connection has no login yet: the token logs it in again
URF.onOpen.push(function () { if (mounted) resume(); });
URF.onClose.push(function () { opsClear(); stopRefresh(); clearGps(); clearReturns(); clearFm(); });

})();