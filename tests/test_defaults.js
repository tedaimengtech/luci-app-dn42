'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const store={defaults:{asn:'4242421044',private_key:'default-private',local_lla:'fe80::9',addresses:['192.0.2.1/32'],allowed_ips:['172.20.0.0/14'],mtu:'1400',ipv6:'0',watchdog:'0'},existing:{private_key:'existing-private'}};
let map,modal,options={},actionCalls=[],notifications=[];
const uci={get:(_,id,key)=>key?store[id]&&store[id][key]:store[id],set:(_,id,key,value)=>{store[id][key]=value;},add:(_,type,name)=>{assert(!store[name]);store[name]={'.type':type};return name;},sections(){},load:()=>Promise.resolve()};
const form={Flag:class{},Value:class{},DummyValue:class{},ListValue:class{},DynamicList:class{},Button:class{},GridSection:class{},Map:class {
 constructor(){map=this;this.data=uci;}
 section(){return {option(type,key){const opt={type,value(){}};options[key]=opt;return opt;},renderMoreOptionsModal(id){modal=id;return Promise.resolve();}};}
 render(){return this;}
}};
const rpc={declare:({method})=>(...args)=>{if(method==='action'){actionCalls.push(args);return Promise.resolve({ok:true,message:'restarted:'+args.join(':')});}return Promise.resolve({ok:true});}};
const ui={addNotification:(_,node,type)=>{notifications.push({node,type});}};
function E(tag,attrs,children){
 const listeners={};
 const node={tag,attrs:attrs||{},children:children||[],value:(attrs&&attrs.value)||'',disabled:!!(attrs&&attrs.disabled),textContent:typeof children==='string'?children:'',className:(attrs&&attrs.class)||'',addEventListener(ev,fn){listeners[ev]=fn;},trigger(ev,payload){return listeners[ev]&&listeners[ev](payload||{preventDefault(){}});}};
 return node;
}
const page=new Function('view','form','uci','rpc','ui','E','L',fs.readFileSync('htdocs/luci-static/resources/view/dn42/peers.js','utf8'))({extend:x=>x},form,uci,rpc,ui,E,{resource:path=>path});
let section;
const original=form.Map.prototype.section;
form.Map.prototype.section=function(){section=original.call(this);return section;};
page.render();

// Verify iface and location are display-only (no manual name input).
assert.equal(options.iface.type,form.DummyValue);
assert.equal(options.location.type,form.DummyValue);

// Exercise custom Add bar: pre-filled ASN from defaults + region code -> dn1044_sha1.
const addBar=section.renderSectionAdd();
const [asnInput,locInput,addBtn,previewEl]=addBar.children;
assert.equal(asnInput.value,'4242421044');
assert.equal(addBtn.disabled,true);

locInput.value='SHA1';
locInput.trigger('input');
assert.equal(previewEl.textContent,'自动名称：dn1044_sha1');
assert.equal(addBtn.disabled,false);
addBtn.trigger('click');

assert.equal(modal,'dn1044_sha1');
assert.equal(map.addedSection,'dn1044_sha1');
assert.equal(store.dn1044_sha1.asn,'4242421044');
assert.equal(store.dn1044_sha1.location,'sha1');
assert.equal(store.dn1044_sha1.iface,'dn1044_sha1');
assert.equal(store.dn1044_sha1.private_key,'default-private');
assert.equal(store.dn1044_sha1.local_lla,'fe80::9');
assert.equal(store.dn1044_sha1.ipv6,'0');
assert.equal(store.dn1044_sha1.watchdog,'0');
assert.deepEqual(store.dn1044_sha1.addresses,['192.0.2.1/32']);
assert.deepEqual(store.dn1044_sha1.allowed_ips,['172.20.0.0/14']);
assert.equal(options.iface.cfgvalue('dn1044_sha1'),'dn1044_sha1');
assert.equal(options.location.cfgvalue('dn1044_sha1'),'sha1');

// Duplicate name should be blocked in preview.
locInput.value='sha1';
locInput.trigger('input');
assert.equal(addBtn.disabled,true);
assert(previewEl.textContent.includes('名称已存在：dn1044_sha1'));

// Too-long location (> 8 chars with 4-digit ASN suffix) should be blocked.
locInput.value='verylongloc';
locInput.trigger('input');
assert.equal(addBtn.disabled,true);
assert(previewEl.textContent.includes('超过 15 字符'));

// AS-prefixed ASN input should be normalized.
asnInput.value='AS4242420099';
locInput.value='tyo2';
locInput.trigger('input');
assert.equal(previewEl.textContent,'自动名称：dn0099_tyo2');
assert.equal(addBtn.disabled,false);
addBtn.trigger('click');
assert.equal(store.dn0099_tyo2.asn,'4242420099');
assert.equal(store.dn0099_tyo2.location,'tyo2');
assert.equal(store.dn0099_tyo2.iface,'dn0099_tyo2');

// Defaults array isolation & existing peers remain untouched.
store.dn1044_sha1.addresses.push('198.51.100.1/32');
assert.equal(store.defaults.addresses.length,1);
store.dn1044_sha1.mtu='1380';
section.renderMoreOptionsModal('dn1044_sha1');
assert.equal(store.dn1044_sha1.mtu,'1380');
section.renderMoreOptionsModal('existing');
assert.deepEqual(store.existing,{private_key:'existing-private'});
store.defaults.mtu='1300';
section.handleAdd(null,null,'4242421044','hkg1');
assert.equal(store.dn1044_hkg1.mtu,'1300');
assert.equal(store.dn1044_sha1.mtu,'1380');

Promise.all([
 options.restart_wg.onclick(null,'existing'),
 options.restart_bgp.onclick(null,'existing')
]).then(()=>{
 assert.deepEqual(actionCalls,[['existing','restart_wg'],['existing','restart_bgp']]);
 assert.equal(notifications.length,2);
 assert.equal(notifications[0].type,'info');
 assert.equal(notifications[1].type,'info');
 console.log('New connection defaults and auto-naming checks passed');
}).catch(e=>{console.error(e);process.exitCode=1;});
