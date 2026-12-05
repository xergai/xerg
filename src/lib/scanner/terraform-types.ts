// Terraform resource types worth showing as their own nodes on the graph.
// Everything else is counted on the provider's node instead.

export const NOTABLE_RESOURCES: Record<string, string> = {
  // AWS
  aws_s3_bucket: "S3 bucket",
  aws_db_instance: "RDS database",
  aws_rds_cluster: "Aurora cluster",
  aws_dynamodb_table: "DynamoDB table",
  aws_lambda_function: "Lambda function",
  aws_ecs_cluster: "ECS cluster",
  aws_ecs_service: "ECS service",
  aws_eks_cluster: "EKS cluster",
  aws_instance: "EC2 instance",
  aws_apprunner_service: "App Runner service",
  aws_sqs_queue: "SQS queue",
  aws_sns_topic: "SNS topic",
  aws_elasticache_cluster: "ElastiCache cluster",
  aws_elasticache_replication_group: "ElastiCache cluster",
  aws_cloudfront_distribution: "CloudFront distribution",
  aws_route53_zone: "Route 53 zone",
  aws_api_gateway_rest_api: "API Gateway",
  aws_apigatewayv2_api: "API Gateway",
  aws_lb: "Load balancer",
  aws_alb: "Load balancer",
  aws_ecr_repository: "Container registry",
  aws_secretsmanager_secret: "Secret",
  aws_cognito_user_pool: "Cognito user pool",
  aws_ses_domain_identity: "SES email domain",
  aws_kinesis_stream: "Kinesis stream",
  aws_msk_cluster: "Kafka cluster",
  aws_mq_broker: "Message broker",
  aws_opensearch_domain: "OpenSearch domain",
  aws_acm_certificate: "TLS certificate",
  // Google Cloud
  google_storage_bucket: "Cloud Storage bucket",
  google_sql_database_instance: "Cloud SQL instance",
  google_cloud_run_service: "Cloud Run service",
  google_cloud_run_v2_service: "Cloud Run service",
  google_cloudfunctions_function: "Cloud Function",
  google_cloudfunctions2_function: "Cloud Function",
  google_container_cluster: "GKE cluster",
  google_pubsub_topic: "Pub/Sub topic",
  google_compute_instance: "Compute instance",
  google_redis_instance: "Memorystore Redis",
  google_bigquery_dataset: "BigQuery dataset",
  google_secret_manager_secret: "Secret",
  google_dns_managed_zone: "DNS zone",
  // Azure
  azurerm_storage_account: "Storage account",
  azurerm_postgresql_flexible_server: "PostgreSQL server",
  azurerm_mssql_server: "SQL server",
  azurerm_linux_web_app: "App Service",
  azurerm_windows_web_app: "App Service",
  azurerm_app_service: "App Service",
  azurerm_kubernetes_cluster: "AKS cluster",
  azurerm_container_app: "Container app",
  azurerm_linux_function_app: "Function app",
  azurerm_function_app: "Function app",
  azurerm_redis_cache: "Redis cache",
  azurerm_key_vault: "Key Vault",
  azurerm_cosmosdb_account: "Cosmos DB",
  azurerm_dns_zone: "DNS zone",
  // Cloudflare
  cloudflare_zone: "DNS zone",
  cloudflare_record: "DNS record",
  cloudflare_dns_record: "DNS record",
  cloudflare_worker_script: "Worker",
  cloudflare_workers_script: "Worker",
  cloudflare_r2_bucket: "R2 bucket",
  cloudflare_pages_project: "Pages project",
  cloudflare_d1_database: "D1 database",
  // Vercel
  vercel_project: "Vercel project",
  vercel_project_domain: "Domain",
};

/** Resource types that run code, used to link a resource to the service it runs. */
export const COMPUTE_RESOURCES = new Set([
  "aws_lambda_function",
  "aws_ecs_service",
  "aws_apprunner_service",
  "aws_instance",
  "google_cloud_run_service",
  "google_cloud_run_v2_service",
  "google_cloudfunctions_function",
  "google_cloudfunctions2_function",
  "azurerm_linux_web_app",
  "azurerm_windows_web_app",
  "azurerm_app_service",
  "azurerm_container_app",
  "azurerm_linux_function_app",
  "azurerm_function_app",
  "cloudflare_worker_script",
  "cloudflare_workers_script",
  "cloudflare_pages_project",
  "vercel_project",
]);

/** Which database or queue a managed resource runs, from its engine settings. */
export function engineToolId(type: string, attrs: Record<string, string>): string | undefined {
  const engine = (attrs.engine ?? attrs.engine_type ?? attrs.database_version ?? "").toLowerCase();
  if (type === "aws_db_instance" || type === "aws_rds_cluster") {
    if (engine.includes("postgres")) return "postgres";
    if (engine.includes("mysql") || engine.includes("mariadb") || engine === "aurora") return "mysql";
  }
  if (type.startsWith("aws_elasticache")) return engine.includes("memcached") ? undefined : "redis";
  if (type === "google_sql_database_instance") {
    if (engine.startsWith("postgres")) return "postgres";
    if (engine.startsWith("mysql")) return "mysql";
  }
  if (type === "google_redis_instance" || type === "azurerm_redis_cache") return "redis";
  if (type === "azurerm_postgresql_flexible_server") return "postgres";
  if (type === "aws_msk_cluster") return "kafka";
  if (type === "aws_mq_broker" && engine.includes("rabbit")) return "rabbitmq";
  return undefined;
}

/** Readable labels for well-known registry modules, keyed by the module's middle path segment. */
export function moduleLabel(source: string): { provider: string; label: string } | undefined {
  const m = source.match(/^(?:registry\.terraform\.io\/)?[\w-]+\/([\w-]+)\/(aws|google|azurerm)$/);
  if (!m) return undefined;
  const words = m[1].replace(/-/g, " ");
  const label = words.length <= 3 ? words.toUpperCase() : `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
  return { provider: m[2], label: `${label} module` };
}
