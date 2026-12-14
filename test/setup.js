// Fixa o nome do bucket para os testes: os servicos carregam o .env via
// dotenv/config e leem AWS_BUCKET_NAME na importacao, entao sem isto as
// assercoes dependeriam do bucket real da maquina. dotenv nao sobrescreve
// variaveis ja definidas, entao este valor vence o do .env local.
process.env.AWS_BUCKET_NAME = 'test-bucket';
