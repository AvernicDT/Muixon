import https from 'node:https';
import os from 'node:os';
import { X509Certificate, randomBytes } from 'node:crypto';
import forge from 'node-forge';

function isPrivate(ip) {
  return /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2[0-9]|3[01])\./.test(ip);
}

export function privateAddresses() {
  return Object.entries(os.networkInterfaces()).flatMap(([name, values]) => (values || [])
    .filter(item => item.family === 'IPv4' && !item.internal && isPrivate(item.address))
    .map(item => ({ name, address: item.address })));
}

function newCertificate(keys, name, days) {
  const certificate=forge.pki.createCertificate();certificate.publicKey=keys.publicKey;
  certificate.serialNumber=`01${randomBytes(15).toString('hex')}`;
  certificate.validity.notBefore=new Date(Date.now()-300000);
  certificate.validity.notAfter=new Date(Date.now()+days*86400000);
  certificate.setSubject([{name:'commonName',value:name}]);
  return certificate;
}

export function createPairingCA() {
  const keys=forge.pki.rsa.generateKeyPair({bits:2048,e:65537});
  const certificate=newCertificate(keys,'Muixon Local Device CA',3650);
  certificate.setIssuer(certificate.subject.attributes);
  certificate.setExtensions([{name:'basicConstraints',cA:true,pathLenConstraint:0,critical:true},{name:'keyUsage',keyCertSign:true,cRLSign:true,critical:true},{name:'subjectKeyIdentifier'}]);
  certificate.sign(keys.privateKey,forge.md.sha256.create());
  return {cert:forge.pki.certificateToPem(certificate),key:forge.pki.privateKeyToPem(keys.privateKey)};
}

export function createPairingCertificate(ca, address) {
  const root=forge.pki.certificateFromPem(ca.cert),privateKey=forge.pki.privateKeyFromPem(ca.key);
  const keys=forge.pki.rsa.generateKeyPair({bits:2048,e:65537});
  const certificate=newCertificate(keys,address,90);
  certificate.setIssuer(root.subject.attributes);
  certificate.setExtensions([{name:'basicConstraints',cA:false,critical:true},{name:'keyUsage',digitalSignature:true,keyEncipherment:true,critical:true},{name:'extKeyUsage',serverAuth:true},{name:'subjectAltName',altNames:[{type:7,ip:address}]}]);
  certificate.sign(privateKey,forge.md.sha256.create());
  return {cert:forge.pki.certificateToPem(certificate),key:forge.pki.privateKeyToPem(keys.privateKey)};
}

export function createMobilePairing(handler, allowedHosts, credentials) {
  let ca=credentials.data.mobileCA||null;
  let listener=null,active=null,starting=false;

  function info() {
    return {addresses:privateAddresses(),active:active?{...active,certificateFingerprint:new X509Certificate(ca.cert).fingerprint256}:null};
  }

  async function start(address) {
    if(starting)throw new Error('Mobile pairing is already being started.');
    if(active?.address===address)return info();
    if(!privateAddresses().some(item=>item.address===address))throw new Error('Choose a private IPv4 address on this computer.');
    starting=true;
    try {
      if(listener)await stop();
      if(!ca){const generated=createPairingCA();await credentials.save('mobileCA',generated);ca=generated;}
      const certificate=createPairingCertificate(ca,address);
      const server=https.createServer({...certificate,minVersion:'TLSv1.2'},handler);
      await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,address,()=>{server.off('error',reject);resolve();});});
      const {port}=server.address();const authority=`${address}:${port}`;
      allowedHosts.add(authority);listener=server;active={address,port,url:`https://${authority}`};
      return info();
    } finally {starting=false;}
  }

  async function stop() {
    if(!listener)return info();
    const previous=listener;allowedHosts.delete(`${active.address}:${active.port}`);listener=null;active=null;
    await new Promise(resolve=>{previous.close(resolve);previous.closeAllConnections?.();});return info();
  }

  function certificate() {if(!ca)throw new Error('Start mobile pairing first.');return ca.cert;}
  return {info,start,stop,certificate};
}
