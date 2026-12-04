# Implantação e homologação do Observa

O Customer Success registra as referências de preparação por organização. Administradores submetem evidências. A revisão exige usuário diferente do autor com permissão de aprovação. Alterações geram nova revisão e evento de auditoria. Use códigos de referência e mantenha os documentos originais no ambiente autorizado.

## Sequência de implantação

1. Alinhar escopo, responsáveis e substitutos no kickoff. Confirmar separação da zona urbana de Teresina e dos demais territórios.
2. Configurar acessos, autorizações das fontes, retenção, janela de serviço e canal de escalonamento.
3. Treinar por perfil em ambiente sintético. Registrar conclusão e exercício usando o modelo segregado. Ensaiar interrupção e recuperação.
4. Registrar as 11 referências G12. Preparar o dossiê com commit, escopo, revisores e orçamento conciliado. Antes de iniciar, comprovar RC2 e ordem formal.
5. Acompanhar cada organização nas semanas D7, D14, D21 e D28. No D30, registrar a avaliação por concessionária. A operação recorrente depende de GA e instrumento comercial separado.

Os CSVs são modelos de aceite, responsabilidades, atendimento e treinamento. Preencha uma cópia por organização. Mantenha credenciais, contratos, documentos privados e dados pessoais fora dos CSVs distribuídos.

## Verificação offline

Execute de dentro de docs/onboarding após preparar uma cópia autorizada do dossiê.

    python -B -m unittest discover -s tests -v
    python -B onboarding_check.py ../caminho-autorizado/dossie.json --phase g12
    python -B onboarding_check.py ../caminho-autorizado/dossie.json --phase pilot
    python -B onboarding_check.py ../caminho-autorizado/dossie.json --phase recurring

Exit 2 indica bloqueio formal. Exit 0 indica que os campos estão consistentes para revisão humana. Confira as evidências reais com revisores distintos, o verificador OBS-020 e o avaliador OBS-023. A tela de evidências e o verificador offline não concedem acesso, não homologam o RC2 e não disparam operação.
