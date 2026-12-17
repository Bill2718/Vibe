export function canView(order, actor) {
  return actor.workshops.includes(order.workshop)
}
