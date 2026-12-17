import assert from 'node:assert/strict'
import { listOrders } from './orders.mjs'
const actor = {workshops: ['A']}
const orders = [{id:1,workshop:'A',closed:false},{id:2,workshop:'A',closed:true},{id:3,workshop:'B',closed:false}]
assert.deepEqual(listOrders(orders, actor).map(row=>row.id), [1,2])
