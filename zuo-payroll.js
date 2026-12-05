(function(root){
  'use strict';
  const RULE_VERSION=2;
  const DAY_MS=86400000;

  function monthInfo(period){
    if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(period))throw new Error('Invalid payroll period');
    const [year,month]=period.split('-').map(Number);
    const first=new Date(Date.UTC(year,month-1,1));
    const sunday=new Date(first.getTime()+((7-first.getUTCDay())%7)*DAY_MS);
    const previous=new Date(Date.UTC(year,month-2,1)).toISOString().slice(0,7);
    return {year,month,sunday,previous};
  }

  function minutesOf(day){
    if(!day||day.absent===true)return 0;
    const value=day.workMin!=null?Number(day.workMin):Number(day.hours)*60;
    return Number.isFinite(value)?Math.max(0,Math.round(value)):0;
  }

  function calculate(emp,period,currentDays,previousDays={}){
    const info=monthInfo(period);
    const configured=Number(emp.holidayRate);
    const rate=Number.isFinite(configured)?Math.max(0,configured):0;
    const weeks=[];
    const absenceMap=new Map();
    const rememberAbsence=(date,day)=>{if(day?.absent===true)absenceMap.set(date,{date,note:day.note||''});};
    for(const [day,data] of Object.entries(currentDays))rememberAbsence(`${period}-${String(day).padStart(2,'0')}`,data);
    for(let end=info.sunday;end.getUTCMonth()===info.month-1;end=new Date(end.getTime()+7*DAY_MS)){
      const start=new Date(end.getTime()-6*DAY_MS);
      let minutes=0;
      const absentDates=[];
      for(let offset=0;offset<7;offset++){
        const date=new Date(start.getTime()+offset*DAY_MS);
        const days=date.getUTCMonth()===info.month-1?currentDays:previousDays;
        const day=days[date.getUTCDate()];
        if(day?.absent===true){
          const iso=date.toISOString().slice(0,10);
          absentDates.push(iso);rememberAbsence(iso,day);
        }
        minutes+=minutesOf(day);
      }
      weeks.push({start:start.toISOString().slice(0,10),end:end.toISOString().slice(0,10),minutes,absentDates,eligible:minutes>=900&&absentDates.length===0});
    }
    const excluded=rate>0?weeks.filter(week=>!week.eligible).map(week=>({
      start:week.start,end:week.end,minutes:week.minutes,absentDates:week.absentDates,
      reason:week.absentDates.length?'결근':'주당 근무시간 15시간 미만'
    })):[];
    return {version:RULE_VERSION,period,basis:'mon-sun/sunday-month',rate,
      candidateCount:weeks.length,eligibleCount:rate>0?weeks.filter(week=>week.eligible).length:0,excluded,
      absences:[...absenceMap.values()].sort((a,b)=>a.date.localeCompare(b.date))};
  }

  function values(emp,saved,assessment){
    if(saved?.confirmed&&saved.payrollSnapshot)return {rate:saved.payrollSnapshot.holidayRate,count:saved.payrollSnapshot.holidayCount};
    if(!(assessment.rate>0))return {rate:0,count:0};
    const empRate=emp.holidayRate==null?null:(Number(emp.holidayRate)||0);
    const employeeChanged=!saved?.confirmed&&saved?.empHolidayRateSnapshot!==undefined&&saved.empHolidayRateSnapshot!==empRate;
    const savedRate=Number(saved?.holiRateVal);
    const rate=saved?.holiRateVal!==undefined&&!employeeChanged&&Number.isFinite(savedRate)?Math.max(0,savedRate):assessment.rate;
    const savedCount=Number(saved?.weekCntVal);
    const previousEligible=Number(saved?.holidayEligibleCount);
    const automatic=saved?.holidayRuleVersion===RULE_VERSION&&Number.isFinite(previousEligible)&&savedCount===previousEligible;
    let count=assessment.eligibleCount;
    if(saved?.confirmed&&Number.isFinite(savedCount))count=Math.max(0,Math.floor(savedCount));
    else if(!automatic&&saved?.weekCntVal!==undefined&&Number.isFinite(savedCount))count=Math.max(0,Math.min(assessment.eligibleCount,Math.floor(savedCount)));
    return {rate,count};
  }

  function detailNote(week){
    const hours=Math.floor(week.minutes/60),minutes=week.minutes%60;
    const reason=week.absentDates?.length?`결근(${week.absentDates.map(date=>date.slice(2).replaceAll('-','.')).join(', ')})으로`:'주 15시간 미만으로';
    return `${week.start.slice(2).replaceAll('-','.')}~${week.end.slice(2).replaceAll('-','.')} ${hours}시간 ${minutes}분: ${reason} 주휴 1회 제외`;
  }

  function notes(assessment,count){
    if(!(assessment.rate>0))return ['직원 주휴단가 미등록(0원/공란): 주휴수당 미적용'];
    const result=assessment.excluded.filter(week=>!week.absentDates?.length).map(detailNote);
    const absenceWeeks=assessment.excluded.filter(week=>week.absentDates?.length);
    if(absenceWeeks.length)result.unshift(`주휴 ${assessment.candidateCount}주 → ${assessment.eligibleCount}주 (${absenceWeeks.map(week=>`${shortDate(week.end)} 주 결근으로 1주 제외`).join(', ')})`);
    if(count<assessment.eligibleCount)result.push(`주휴 지급 횟수 관리자 조정: ${assessment.eligibleCount}회 중 ${count}회 지급`);
    return result;
  }

  function metadata(assessment,count){
    return {holidayRuleVersion:RULE_VERSION,holidayWeekBasis:assessment.basis,
      holidayEligibleCount:assessment.eligibleCount,holidayExclusions:assessment.excluded,
      holidayNotes:notes(assessment,count),payrollAbsences:assessment.absences||[]};
  }

  function displayNotes(saved,assessment,count){
    if(!saved?.confirmed||!saved.holidayNotes)return notes(assessment,count);
    const savedNotes=saved.holidayNotes;
    if(!savedNotes.some(line=>line.startsWith('주휴 ')&&line.includes('주 결근으로 1주 제외')))return savedNotes;
    const duplicates=new Set(assessment.excluded.filter(week=>week.absentDates?.length).map(detailNote));
    return savedNotes.filter(line=>!duplicates.has(line));
  }

  function shortDate(date){return `${Number(date.slice(5,7))}/${Number(date.slice(8,10))}`;}

  function absenceText(assessment){
    return (assessment.absences||[]).map(item=>`${shortDate(item.date)}${item.note?` (${item.note})`:''}`).join(', ');
  }

  function displayAssessment(saved,current){
    if(!saved?.confirmed)return current;
    if(saved.payrollSnapshot)return saved.payrollSnapshot.assessment;
    // Old documents cannot recover details that were never saved; never insert current absences into them.
    return {...current,rate:current.rate>0?Number(saved.holiRateVal)||0:0,candidateCount:saved.holidayEligibleCount??saved.weekCntVal??0,
      eligibleCount:saved.holidayEligibleCount??saved.weekCntVal??0,excluded:saved.holidayExclusions||[],absences:saved.payrollAbsences||[]};
  }

  function snapshot(emp,h,holiday,assessment,bonus,etc,tax){
    const base=Math.round(h*(emp.rate||0));
    const holi=Math.round(holiday.rate*holiday.count),gross=base+holi+bonus+etc;
    const {deductions,totalDeduct}=tax(emp.empType||'기타',gross,h);
    return {version:1,h,rate:emp.rate||0,empType:emp.empType||'기타',base,holi,bonus,etc,gross,
      deductions,totalDeduct,net:Math.round(gross-totalDeduct),holidayRate:holiday.rate,holidayCount:holiday.count,assessment};
  }

  async function load(emp,period,currentDays){
    const info=monthInfo(period);
    const query=month=>db.collection('workHours').where('cafeId','==',currentCafe.id).where('empId','==',emp.id).where('period','==',month).get();
    if(!currentDays)currentDays=getWorkDaysFromSnapshot(await query(period));
    let previousDays={};
    if(Number(emp.holidayRate)>0&&info.sunday.getUTCDate()<7){
      previousDays=getWorkDaysFromSnapshot(await query(info.previous));
    }
    return calculate(emp,period,currentDays,previousDays);
  }

  const api={calculate,values,notes,metadata,load,absenceText,displayAssessment,snapshot,displayNotes};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  root.ZuoPayroll=api;
})(typeof window!=='undefined'?window:globalThis);
