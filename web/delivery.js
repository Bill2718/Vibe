import { desktopGuide, api, modal, esc, route, state, close, notify } from './ui.js'

export async function mountDelivery(container, recordId) {
  if (!container) return
  const path = route('delivery/' + recordId)
  const local = route('local/delivery/' + recordId)
  const reload = () => mountDelivery(container, recordId)
  try {
    const delivery = await api(path)
    if (!container.isConnected) return
    const labels = {
      pending: '待交付测试',
      pushed: '已交付，待测试端核对',
      verified: '测试端已独立核对提交',
      rebound: '仓库已更换，需重新登记开发版本',
    }
    container.innerHTML = '<h3>代码交付</h3><p>' + esc(labels[delivery.status]) + '</p>' +
      (delivery.status === 'verified'
        ? '<p class="muted">若包含可直接使用的交付文件，请先测试原件，再另行构建作对照。</p>' : '') +
      '<p role="status"></p>'
    const add = (label, onclick) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'soft'
      button.textContent = label
      button.onclick = state.localGit ? onclick : () => desktopGuide(label, '代码开发 › 代码交付')
      container.append(button)
    }
    if (delivery.canPush && delivery.status === 'pending')
      add('交付测试', () =>
        modal(
          '确认交付测试',
          '<p>目标仓库 ' +
            esc(delivery.repo.source) +
            '</p><p>提交 ' +
            esc(delivery.sha) +
            '</p><p>将登记提交推送到独立分支 <code>' +
            esc(delivery.branch) +
            '</code>。</p>',
          '确认推送',
          async () => {
            await api(local + '/push', { confirm: true })
            close(true)
            await reload()
            notify('已交付，等待测试端核对提交')
            return false
          },
        ),
      )
    if (delivery.canVerify && ['pushed', 'verified'].includes(delivery.status))
      add('核对测试提交', async (event) => {
        const button = event.currentTarget
        button.disabled = true
        try {
          await api(local + '/verify', {})
          await reload()
        } catch (error) {
          if (container.isConnected) container.querySelector('[role=status]').textContent = error.message
        } finally {
          button.disabled = false
        }
      })
  } catch (error) {
    if (container.isConnected) container.textContent = error.message
  }
}
