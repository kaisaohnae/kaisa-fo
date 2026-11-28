# kaisa-fo
Next.js 16 · React 19 · TypeScript 프론트 (정적 export).

- 개발: `npm run dev` (포트 5551, 점유 프로세스 자동 종료 — `scripts/dev.cjs`)
- 검사: `npm run typecheck`, `npm run test:photo`(`scripts/check-photo-*.cjs`)
- /photo 에디터: UI·hook은 `src/components/photo`, 순수 로직은 `src/modules/photo`. 규칙은 `docs/photo-editor-maintenance.md`
- 다국어: `src/i18n` · 공통 UI: `src/ui-kit`, `src/ui-components`
- 구조: `src/app`(라우트), `src/components`, `src/store`, `src/config`, `src/type`
- `node_modules`, `.next`, `out`은 읽거나 수정하지 않는다
