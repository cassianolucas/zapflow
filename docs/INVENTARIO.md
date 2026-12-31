# Inventário para o multi-tenant

Tirado do servidor em execução (rotas registradas no Express e tabelas criadas no PostgreSQL).

## Tabelas

**Por unidade** (97; levam `tenant_id` e `unidade_id`): ad_accounts, agents, ai_budget_reservations, ai_budgets, ai_fx_rates, ai_price_table, ai_usage_events, api_keys, apontamentos, avaliacoes, avisos, avisos_lidos, avisos_whats, campaign_dimensions, campaign_metrics, campaigns, campos, campos_valores, catalog_automation_runs, catalog_categories, combinados, comissoes, consult_chats, consult_embeddings, consult_knowledge, consult_learnings, contact_touchpoints, contacts, contrato_escopos, contrato_itens, conversion_queue, custom_tools, document_templates, elos, eventos, expenses, fin_accounts, fin_audit_log, fin_categories, fin_contracts, fin_cost_centers, fin_entries, fin_entry_payments, fin_imports, fin_pix_charges, funis, geo_cep, geo_endereco, import_templates, kanban_history, kg_edges, kg_nodes, meeting_history, meetings, messages, negociacoes, notas_internas, order_item_snapshots, orders, pacote_usos, pacotes, pos_venda, processo_dependencias, processo_entregaveis, processo_etapas, processo_materiais, processo_modelos, processos, product_components, product_suppliers, products, proposals, proposta_itens, purchase_order_items, purchase_orders, reconciliation_queue, regras, regras_execucoes, report_imports, report_metric_history, sequencias, settings, status_enviados, stock_movements, suppliers, sync_runs, tracking_clicks, tracking_events, tracking_links, tracking_sites, validacoes, wa_jids, wa_numeros, wa_presenca, wa_setor_membros, wa_setores, workflows.

**Por organização** (26; levam `tenant_id`): chat_lidos, chat_mensagens, migracao_quarentena, rede_acessos, rede_ajustes, rede_auditoria, rede_avisos_whats, rede_calendario, rede_cargos, rede_catalogo, rede_comissoes, rede_cronometros, rede_empresas, rede_evento_pessoas, rede_eventos, rede_jornadas, rede_links_cliente, rede_migracoes, rede_mural, rede_mural_lidos, rede_padroes, rede_perfis, rede_rateios, rede_unidades, tenant_settings, tenant_users.

**Globais** (7): `tenants`, `auth_users`, `auth_sessions`, `auth_audit_log`, `plataforma_admins`, `plataforma_auditoria`, `plataforma_planos`. As três últimas só o módulo da plataforma enxerga. Uma pessoa pode ser de várias organizações, por isso a conta é global; sessão e registro de acesso guardam a organização escolhida. Também têm RLS.

O catálogo de APIs públicas fica em arquivo, é igual para todos e não tem dado de cliente.

## Rotas (515)

| Grupo | Rotas |
| --- | --- |
| `/api/agent-skills` | 3 |
| `/api/agents` | 3 |
| `/api/ajustes` | 3 |
| `/api/auth` | 13 |
| `/api/plataforma` | 9 |
| `/api/avisos` | 5 |
| `/api/backup-unidade` | 4 |
| `/api/bootstrap` | 1 |
| `/api/calendario` | 3 |
| `/api/campos` | 6 |
| `/api/carteira` | 3 |
| `/api/catalog` | 37 |
| `/api/comissoes` | 4 |
| `/api/company-profile` | 2 |
| `/api/construtor` | 11 |
| `/api/consult` | 28 |
| `/api/contacts` | 30 |
| `/api/contratos` | 4 |
| `/api/conversas` | 13 |
| `/api/custom-tools` | 4 |
| `/api/customers` | 4 |
| `/api/daily-close` | 2 |
| `/api/doc-templates` | 6 |
| `/api/documents` | 1 |
| `/api/equipe` | 12 |
| `/api/expenses` | 2 |
| `/api/finance` | 31 |
| `/api/funis` | 3 |
| `/api/gestao` | 2 |
| `/api/health` | 1 |
| `/api/horas` | 8 |
| `/api/integrations` | 9 |
| `/api/kanban` | 2 |
| `/api/mapa` | 3 |
| `/api/mcp` | 2 |
| `/api/meetings` | 7 |
| `/api/mesa` | 3 |
| `/api/metrics` | 1 |
| `/api/negociacoes` | 6 |
| `/api/orders` | 2 |
| `/api/packs` | 3 |
| `/api/pacotes` | 3 |
| `/api/padroes` | 5 |
| `/api/perfil` | 6 |
| `/api/pos-venda` | 6 |
| `/api/processos` | 39 |
| `/api/products` | 2 |
| `/api/proposals` | 11 |
| `/api/rastro` | 1 |
| `/api/rede` | 56 |
| `/api/settings` | 9 |
| `/api/suppliers` | 3 |
| `/api/system` | 19 |
| `/api/tracking` | 29 |
| `/api/uploads` | 1 |
| `/api/v1` | 8 |
| `/api/voice` | 1 |
| `/api/whatsapp` | 13 |
| `/api/workflows` | 1 |
| `/c/:token` | 2 |
| `/mcp` | 1 |
| `/r/:slug` | 1 |
| `/t/collect` | 1 |
| `/t/sdk.js` | 1 |

## Entradas sem login

| Endereço | Como acha a organização |
| --- | --- |
| `POST /api/whatsapp/webhook` | `?u=` da unidade + token do número ou assinatura da Meta |
| `/t/collect`, `/t/sdk.js`, `/r/:slug` | `?u=` da unidade |
| `/mcp` | `?u=` + token da unidade |
| `/api/v1/*` | `?u=` da unidade + chave de API dela |
| `/c/:token` | o próprio link do cliente |

## Jobs

| Job | Quando | Arquivo |
| --- | --- | --- |
| Avisos (e envio no WhatsApp) | a cada 30 min | `avisos.mjs` |
| Regras de tempo | a cada 30 min | `regras.mjs` |
| Cliente no loop | a cada 30 min | `cliente-no-loop.mjs` |
| Recursos e horas | a cada 30 min | `recursos.mjs` |
| Carteira | a cada 3 h | `carteira.mjs` |
| Reações a eventos (regras, pacotes, dependências, carteira, recursos) | logo após o pedido | `setImmediate`, herda a organização do pedido |
| WhatsApp por QR | processo próprio por número | `wa-numeros.mjs` |
