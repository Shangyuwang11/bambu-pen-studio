'use strict';
const tls=require('node:tls');
const {X509Certificate}=require('node:crypto');
// The serial is an identifier. Node's DNS normalization can treat a numeric
// label as an IPv4 number and discard it. TLS still verifies the certificate
// chain before invoking this check. Never fall back to CN over a SAN.
function checkPrinterIdentity(serial,cert){
 if(typeof serial==='string'&&/^[0-9]{15}$/.test(serial)){
  if(cert.subjectaltname===undefined){
   if(cert.subject?.CN===serial)return;
  }else if(cert.raw){
   // Parse SANs from DER, never split the escaped display string. A DNS
   // entry must match the complete serial even if other names are listed.
   try{
    const x509=new X509Certificate(cert.raw);
    if(x509.checkHost(serial,{subject:'never',wildcards:false})===serial)return;
   }catch{/* Reject an unreadable certificate. */}
  }
  return connectionError({code:'ERR_TLS_CERT_ALTNAME_INVALID'});
 }
 return tls.checkServerIdentity(serial,cert);
}
// Node's original error contains both the entered serial and the certificate CN.
// Keep the diagnostic code, never pass the certificate or its identity over IPC.
function connectionError(error){
 if(error?.code!=='ERR_TLS_CERT_ALTNAME_INVALID')return error;
 return Object.assign(Error('打印机证书与序列号不匹配。请在同一台打印机上核对当前 IP 和设备序列号，注意区分 0 和 O。'),{code:error.code});
}
// This exact storage diagnostic does not describe the motion system. It may
// only be separated from motion faults when the full HMS list is explicitly
// clear. Every other fault keeps the normal movement block.
// Bambu HMS code bits 31..16 encode level: 4 is informational.
// Unknown/malformed levels remain blocking; do not silently ignore faults.
function blockingHms(state){return Array.isArray(state?.hms)?state.hms.filter(h=>!Number.isInteger(h?.code)||((h.code>>>16)&65535)!==4):[];}
const STORAGE_FAULT=0x0500C010;
function storageFault(state){return state?.print_error===STORAGE_FAULT&&Array.isArray(state.hms)&&blockingHms(state).length===0;}
function motionFaulted(state){return state?.print_error!==0&&!storageFault(state)||!!blockingHms(state).length;}
// FAILED is a terminal result in Bambu Studio, not an active print. When the
// printer has also cleared both task names and its stage, no local stop receipt
// is needed to start a new calibration. This establishes availability only;
// it never establishes XYZ coordinates or a cancelled job's return position.
function clearedFailedTask(state){return state?.gcode_state==='FAILED'&&state.print_error===0&&Array.isArray(state.hms)&&blockingHms(state).length===0&&state.gcode_file===''&&state.subtask_name===''&&state.stg_cur===255;}
function taskIdle(state){return ['IDLE','FINISH'].includes(state?.gcode_state)||clearedFailedTask(state);}
// Bitwise operators coerce strings and negative numbers, including -1, to
// apparently valid XYZ bits. Only accept a reported unsigned status word.
function validHomeFlag(flag){return Number.isInteger(flag)&&flag>=0&&flag<=0xffffffff;}
function axesHomed(flag){return validHomeFlag(flag)&&(flag&7)===7;}
function storageWarning(state){
 if(state?.sdcardState==='readonly')return '存储卡只读，无法上传文件。可改用边画边调整。';
 if(state?.sdcardState==='abnormal')return '打印机报告存储卡异常，请检查卡后刷新状态。可改用边画边调整。';
 return '';
}
function fileBlockedReason(state){
 if(motionFaulted(state))return 'printer_fault';
 if(storageWarning(state))return 'sdcard_'+state.sdcardState;
 if(storageFault(state))return 'storage_fault';
 return state?.sdcard===true?null:'missing_sdcard';
}
function assertOperation(state,operation='motion'){
 if(!['motion','file'].includes(operation))throw Error('Printer operation is invalid');
 if(operation==='motion'){if(motionFaulted(state))throw Error('Printer reports a fault');return;}
 const reason=fileBlockedReason(state);
 if(storageWarning(state)&&reason!=='printer_fault')throw Error(storageWarning(state));
 if(reason==='storage_fault')throw Error('存储卡异常影响整图上传，请使用边画边调整或先处理存储卡');
 if(reason==='printer_fault')throw Error('Printer reports a fault');
 if(reason==='missing_sdcard')throw Error('独立绘画需要打印机中有可用的存储卡');
}
module.exports={checkPrinterIdentity,connectionError,blockingHms,STORAGE_FAULT,storageFault,storageWarning,motionFaulted,clearedFailedTask,taskIdle,validHomeFlag,axesHomed,fileBlockedReason,assertOperation};
