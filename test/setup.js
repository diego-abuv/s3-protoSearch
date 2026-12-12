// Ambiente deterministico para os testes: os servicos carregam o .env via
// dotenv/config, entao sem isto a suite dependeria dos valores reais da
// maquina (ex: nome do bucket). dotenv nao sobrescreve variaveis ja
// definidas, entao estes valores vencem os do .env local.
process.env.AWS_BUCKET_NAME = 'test-bucket';
