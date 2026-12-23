'use strict';
'require view';
'require form';
'require uci';
'require rpc';
'require ui';
var commit=rpc.declare({object:'uci',method:'commit',params:['config']});
var preview=rpc.declare({object:'luci.dn42',method:'preview',params:['name']});
var remove=rpc.declare({object:'luci.dn42',method:'remove',params:['name']});
var apply = rpc.declare({object:'luci.dn42', method:'apply', params:['name']});
var action = rpc.declare({object:'luci.dn42', method:'action', params:['name','operation']});
function generatePeerName(asn,location){
 var a=String(asn==null?'':asn).trim().replace(/^as/i,'');
 var l=String(location==null?'':location).trim().toLowerCase();
 if(!/^\d+$/.test(a))return {ok:false,error:'请填写有效的远端 ASN（纯数字）'};
 var asnNum=Number(a);
 if(!Number.isInteger(asnNum)||asnNum<1||asnNum>4294967295)return {ok:false,error:'ASN 必须在 1 到 4294967295 之间'};
 if(!l)return {ok:false,error:'请填写地区码（如 sha1）'};
 if(!/^[a-z0-9][a-z0-9_]*$/.test(l))return {ok:false,error:'地区码仅支持字母、数字和下划线，且需以字母或数字开头'};
 var suffix=a.length>4?a.slice(-4):a;
 var name='dn'+suffix+'_'+l;
 if(name.length>15)return {ok:false,error:'生成名称 '+name+' 超过 15 字符，请缩短地区码（最多 '+(15-3-suffix.length)+' 字符）'};
 return {ok:true,name:name,asn:a,location:l};
}
return view.extend({
 load: function() { return Promise.all([uci.load('dn42'),uci.load('firewall')]); },
 render: function() {
 var m = new form.Map('dn42','DN42 连接','连接名称与 WireGuard 接口按 dn<ASN后4位>_<地区码> 自动生成（如 dn1044_sha1），新增时只需确认 ASN 并填写地区码。先保存，再生成并应用。现有手工配置不会被自动接管。');
 var s=m.section(form.GridSection,'peer','连接'); s.addremove=true; s.anonymous=false;
 s.renderSectionAdd=function(){
  if(!this.addremove)return E([]);
  var defaultAsn=m.data.get('dn42','defaults','asn')||'';
  var asnInput=E('input',{type:'text',class:'cbi-input-text dn42-add-asn',placeholder:'远端 ASN（如 4242421044）',value:defaultAsn,disabled:m.readonly||null});
  var locInput=E('input',{type:'text',class:'cbi-input-text dn42-add-loc',placeholder:'地区码（如 sha1）',disabled:m.readonly||null});
  var previewEl=E('span',{class:'dn42-name-preview'},'');
  var addBtn=E('button',{type:'button',class:'btn cbi-button cbi-button-add',disabled:true},'添加连接');
  function updatePreview(){
   var gen=generatePeerName(asnInput.value,locInput.value);
   if(gen.ok){
    if(m.data.get('dn42',gen.name)){
     previewEl.textContent='名称已存在：'+gen.name;
     previewEl.className='dn42-name-preview dn42-name-invalid';
     addBtn.disabled=true;
    }else{
     previewEl.textContent='自动名称：'+gen.name;
     previewEl.className='dn42-name-preview';
     addBtn.disabled=!!m.readonly;
    }
   }else{
    previewEl.textContent=(asnInput.value.trim()||locInput.value.trim())?gen.error:'确认 ASN 并填写地区码以自动生成名称';
    previewEl.className='dn42-name-preview dn42-name-invalid';
    addBtn.disabled=true;
   }
  }
  function submit(ev){
   var gen=generatePeerName(asnInput.value,locInput.value);
   if(!gen.ok){ui.addNotification(null,E('p',{},gen.error),'error');return Promise.resolve();}
   if(m.data.get('dn42',gen.name)){ui.addNotification(null,E('p',{},'连接 '+gen.name+' 已存在，请更换地区码'),'error');return Promise.resolve();}
   locInput.value='';
   updatePreview();
   return s.handleAdd(ev,gen.name,gen.asn,gen.location);
  }
  function onKeydown(ev){if(ev.key==='Enter'){ev.preventDefault();if(!addBtn.disabled)submit(ev);}}
  if(asnInput.addEventListener){asnInput.addEventListener('input',updatePreview);asnInput.addEventListener('keydown',onKeydown);}
  if(locInput.addEventListener){locInput.addEventListener('input',updatePreview);locInput.addEventListener('keydown',onKeydown);}
  if(addBtn.addEventListener)addBtn.addEventListener('click',submit);
  updatePreview();
  return E('div',{class:'cbi-section-create dn42-create-bar'},[asnInput,locInput,addBtn,previewEl]);
 };
 s.handleAdd=function(ev,name,asn,location){
  var resolvedName=name,resolvedAsn=asn,resolvedLocation=location;
  if(resolvedAsn!==undefined&&resolvedLocation!==undefined){
   var gen=generatePeerName(resolvedAsn,resolvedLocation);
   if(!gen.ok){ui.addNotification(null,E('p',{},gen.error),'error');return Promise.resolve();}
   resolvedName=gen.name;resolvedAsn=gen.asn;resolvedLocation=gen.location;
  }
  if(!resolvedName||m.data.get('dn42',resolvedName)){
   ui.addNotification(null,E('p',{},resolvedName?'连接 '+resolvedName+' 已存在，请更换地区码':'无效连接名称'),'error');
   return Promise.resolve();
  }
  var id=m.data.add('dn42','peer',resolvedName);
  ['enabled','watchdog','asn','kind','private_key','preshared_key','listen_port','keepalive','local_lla','remote_lla','addresses','allowed_ips','mtu','zone','listen_zone','ipv4','ipv6','transit','rr_client','internal4','internal6'].forEach(function(key){
   var value=m.data.get('dn42','defaults',key);
   if(value!==undefined&&value!==null)m.data.set('dn42',id,key,Array.isArray(value)?value.slice():value);
  });
  if(resolvedAsn!==undefined)m.data.set('dn42',id,'asn',resolvedAsn);
  if(resolvedLocation!==undefined)m.data.set('dn42',id,'location',resolvedLocation);
  m.data.set('dn42',id,'iface',id);
  m.addedSection=id;
  return this.renderMoreOptionsModal(id);
 };
 s.handleRemove=function(id){if(!window.confirm('删除此连接的 WireGuard、BIRD 和防火墙配置？'))return Promise.resolve();return remove(id).then(function(r){if(!r||!r.ok){ui.addNotification(null,E('pre',{},(r&&r.message)||'删除失败'),'error');return;}uci.remove('dn42',id);return m.save().then(function(){return commit('dn42');}).then(function(){window.location.reload();});}).catch(function(e){ui.addNotification(null,E('pre',{},(e&&e.message)||String(e)),'error');});};
 function field(type,key,title,def) { var o=s.option(type,key,title); if(type===form.Flag)o.rmempty=false; if(['enabled','asn','location','kind','iface','generate'].indexOf(key)<0)o.modalonly=true; if(def!==undefined)o.default=def; return o; }
 field(form.Flag,'enabled','启用','1');
 field(form.Flag,'watchdog','断连自动重启 WireGuard','1');
 field(form.Value,'asn','远端 ASN').datatype='uinteger';
 var o=field(form.DummyValue,'location','地区码');o.cfgvalue=function(section_id){return uci.get('dn42',section_id,'location')||'—';};
 o=field(form.DummyValue,'iface','WireGuard 接口（自动生成）');o.cfgvalue=function(section_id){return uci.get('dn42',section_id,'iface')||section_id;};
 field(form.Value,'label','备注名称（可选，留空显示自动名称）');
 o=field(form.ListValue,'kind','类型','ebgp');o.value('ebgp','eBGP');o.value('ibgp','iBGP');
 field(form.Value,'public_key','远端公钥');
 o=field(form.Value,'private_key','本地私钥（留空自动生成）');o.password=true;
 o=field(form.Value,'preshared_key','PSK（可选）');o.password=true;
 field(form.Value,'endpoint','远端域名 / IP（被动模式留空）');
 field(form.Value,'endpoint_port','远端 UDP 端口').datatype='port';
 field(form.Value,'listen_port','本地 UDP 端口（留空自动）').datatype='port';
 field(form.Value,'keepalive','NAT 保活秒数','25').datatype='range(0,65535)';
 field(form.Value,'local_lla','本地 LLA','fe80::1').datatype='ip6addr';
 field(form.Value,'remote_lla','远端 LLA','fe80::2').datatype='ip6addr';
 field(form.DynamicList,'addresses','额外本地地址').datatype='cidr';
 field(form.DynamicList,'allowed_ips','AllowedIPs').datatype='cidr';
 field(form.Value,'mtu','MTU','1420').datatype='range(1280,9000)';
 o=field(form.ListValue,'zone','防火墙区域');uci.sections('firewall','zone',function(z){o.value(z.name);});
 o=field(form.ListValue,'listen_zone','外层 UDP 入站区域（指定本地端口时）');o.value('','不自动放行');uci.sections('firewall','zone',function(z){o.value(z.name);});
 field(form.Flag,'ipv4','IPv4','1');field(form.Flag,'ipv6','IPv6','1');
 field(form.Flag,'transit','使用 transit 模板','0');
 field(form.Flag,'rr_client','iBGP RR 客户端','0');
 field(form.DynamicList,'internal4','iBGP 允许交换的 IPv4 前缀').datatype='cidr4';
 field(form.DynamicList,'internal6','iBGP 允许交换的 IPv6 前缀').datatype='cidr6';
 function peerAction(key,title,label,op){var btn=field(form.Button,key,title);btn.editable=true;btn.inputtitle=label;btn.inputstyle='reload';btn.onclick=function(ev,id){return action(id,op).then(function(r){ui.addNotification(null,E('pre',{},(r&&r.message)||JSON.stringify(r)),r&&r.ok?'info':'error');}).catch(function(e){ui.addNotification(null,E('pre',{},(e&&e.message)||String(e)),'error');});};return btn;}
 peerAction('restart_wg','WireGuard 控制','重启 WireGuard','restart_wg');
 peerAction('restart_bgp','BGP 控制','重启 BGP','restart_bgp');
 o=field(form.Button,'generate','应用连接');o.editable=true;o.inputtitle='保存并应用';o.inputstyle='apply';
 o.onclick=function(ev,id){return m.save().then(function(){return commit('dn42');}).then(function(){return preview(id).then(function(r){if(!r||!r.ok) return r||{ok:false,message:'预览失败'};return new Promise(function(resolve){ui.showModal('确认配置',[E('pre',{style:'max-height:60vh;overflow:auto'},r.message),E('button',{class:'btn cbi-button cbi-button-neutral',click:function(){ui.hideModal();resolve({ok:true,message:'已取消'});}},'取消'),E('button',{class:'btn cbi-button cbi-button-positive',click:function(){ui.hideModal();apply(id).then(resolve,function(e){resolve({ok:false,message:(e&&e.message)||String(e)});});}},'应用')]);});});}).then(function(r){ui.addNotification(null,E('pre',{},(r&&r.message)||JSON.stringify(r)),r&&r.ok?'info':'error');}).catch(function(e){ui.addNotification(null,E('pre',{},(e&&e.message)||String(e)),'error');});};
 return Promise.resolve(m.render()).then(function(node){return E('div',{class:'dn42-page'},[E('link',{rel:'stylesheet',href:L.resource('dn42/style.css')}),node]);});
 }
});
