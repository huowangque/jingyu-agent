import ts from 'typescript'
import fs from 'node:fs'
import path from 'node:path'

// Use TypeScript's built-in import cleanup. Keep the authored order of
// side-effect-only imports (especially the UI style sheets).
const root = process.cwd()
const file = ts.readConfigFile('tsconfig.json', ts.sys.readFile)
const project = ts.parseJsonConfigFileContent(file.config, ts.sys, root)
const service = ts.createLanguageService({
  ...ts.sys,
  useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
  getCompilationSettings: () => project.options,
  getScriptFileNames: () => project.fileNames,
  getScriptVersion: () => '1',
  getScriptSnapshot: (name) => {
    const data = ts.sys.readFile(name)
    return data === undefined ? undefined : ts.ScriptSnapshot.fromString(data)
  },
  getCurrentDirectory: () => root,
  getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
})
for (const name of project.fileNames) {
  const changes = service.organizeImports(
    { type: 'file', fileName: name, mode: 'RemoveUnused' },
    {},
    { quotePreference: 'single' },
  )
  for (const edit of changes) {
    if (path.resolve(edit.fileName) !== path.resolve(name)) throw new Error('unexpected change')
    let text = fs.readFileSync(name, 'utf8')
    for (const { span, newText } of edit.textChanges
      .slice()
      .sort((a, b) => b.span.start - a.span.start)) {
      text = text.slice(0, span.start) + newText + text.slice(span.start + span.length)
    }
    fs.writeFileSync(name, text)
  }
}
service.dispose()
