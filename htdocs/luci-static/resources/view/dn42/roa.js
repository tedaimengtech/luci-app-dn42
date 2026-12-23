'use strict';
'require view';
'require form';
'require rpc';
'require ui';
var commit=rpc.declare({object:'uci',method:'commit',params:['config']});
var update=rpc.declare({object:'luci.dn42',method:'roa'});
var schedule=rpc.declare({object:'luci.dn42',method:'schedule'});
var watchdog=rpc.declare({object:'luci.dn42',method:'watchdog'});
function notify(r){ui.addNotification(null,E('pre',{},(r&&r.message)||JSON.stringify(r)),r&&r.ok?'info':'error');}
function notifyError(e){ui.addNotification(null,E('pre',{},(e&&e.message)||String(e)),'error');}
return view.extend({render:function(){
 var m=new form.Map('dn42','ROA、模板与断连检测','沿用 /etc/bird 的文件结构。可配置每小时 ROA 自动更新，以及周期性 peer 断连检测（断连时自动重启 WireGuard）。修改定时选项后请点击“应用定时设置”。');
 var s=m.section(form.NamedSection,'settings','global');
 ['bird_conf','normal_template','transit_template','roa4_url','roa6_url'].forEach(function(k){s.option(form.Value,k,({bird_conf:'主配置路径',normal_template:'非 transit 模板',transit_template:'transit 模板',roa4_url:'IPv4 HTTPS 来源',roa6_url:'IPv6 HTTPS 来源'})[k]);});
 var o=s.option(form.Flag,'roa_auto','每小时自动更新 ROA');o.default='0';o.rmempty=false;
 o=s.option(form.Value,'roa_minute','ROA 每小时第几分钟更新');o.default='17';o.datatype='range(0,59)';
 o=s.option(form.Flag,'watchdog_auto','自动检测 peer 断连并重启 WireGuard');o.default='0';o.rmempty=false;
 o=s.option(form.Value,'watchdog_interval','断连检测间隔（分钟）');o.default='5';o.datatype='range(1,60)';
 o=s.option(form.Value,'watchdog_timeout','WireGuard 握手超时（秒）');o.default='180';o.datatype='range(60,3600)';
 o=s.option(form.Value,'watchdog_cooldown','单连接重启冷却（秒）');o.default='300';o.datatype='range(60,86400)';
 o=s.option(form.Button,'schedule','应用定时设置');o.inputtitle='应用定时设置';o.inputstyle='apply';o.onclick=function(){return m.save().then(function(){return commit('dn42');}).then(schedule).then(notify).catch(notifyError);};
 o=s.option(form.Button,'update','ROA 手动更新');o.inputtitle='立即更新 ROA';o.inputstyle='action';o.onclick=function(){return m.save().then(function(){return commit('dn42');}).then(update).then(notify).catch(notifyError);};
 o=s.option(form.Button,'run_watchdog','断连手动检测');o.inputtitle='立即检测断连';o.inputstyle='action';o.onclick=function(){return m.save().then(function(){return commit('dn42');}).then(watchdog).then(notify).catch(notifyError);};
 return Promise.resolve(m.render()).then(function(node){return E('div',{class:'dn42-page'},[E('link',{rel:'stylesheet',href:L.resource('dn42/style.css')}),node]);});
}});
