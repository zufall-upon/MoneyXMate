import {newPlannerInput as createInput} from '../src/planner-model.mjs';
// Explicit assumptions for legacy calculation scenarios, never app defaults.
export function newPlannerInput(...args){const input=createInput(...args);input.monthly_sales.forEach(m=>m.receipt_date=input.year+'-'+String(m.month).padStart(2,'0')+'-28');Object.assign(input.tax,{blue:650000,resident_levy:6200,business_rate:5,business_months:12});return input;}
