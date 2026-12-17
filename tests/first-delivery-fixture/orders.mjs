import { canView } from './permissions.mjs'
// 班组长只能查询本人授权车间的维修工单
export function listOrders(orders, actor) {
  return orders.filter(order => canView(order, actor))
}
