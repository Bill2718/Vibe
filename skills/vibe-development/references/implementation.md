仅在授权的隔离工作区执行。核对设计版本、基线和已有差异，不覆盖他人工作。按依赖逐步编码，逐项记录状态与实际结果。失败先定位再修复，依赖项未完成时不推进后续步骤。核实模型建议的命令和副作用后再执行。

在授权工作区通过 Vibe 插件的受信执行工具调用 execution.mjs，通过标准输入传 JSON。
1. 输入 {plan} 取得 snapshot。开工时核对文件范围，最终回归前后核对 fingerprint 一致。每个 DEV 的最新实测记录含 step、fingerprint、command、exit、observed。保留早期失败记录 red，不得给旧测试补写新指纹。
2. 输入 {action:"prepare",plan,results,red} 生成本地评审材料。results 仅含最终状态的测试记录。核对完整性与外发权限后，原样作为 code-review 的 artifact。敏感内容不得发送。无效、过大或未获授权时报告未评审。
3. 输入 {action:"deliver",plan,results,red,review}，review 为独立评审返回值。检查通过后按交接规则整理记录。改动后重新测试、准备材料并评审，不能复用失效结论。
