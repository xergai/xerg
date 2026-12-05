terraform {
  backend "s3" {
    bucket = "acme-terraform-state"
    key    = "prod.tfstate"
    region = "us-east-1"
  }
}

provider "aws" {
  region = "us-east-1"
}

resource "aws_s3_bucket" "exports" {
  bucket = "acme-exports"
}

resource "aws_db_instance" "main" {
  identifier     = "acme-prod"
  engine         = "postgres"
  instance_class = "db.t4g.micro"
}

resource "cloudflare_record" "app" {
  zone_id = var.zone_id
  name    = "app"
  type    = "CNAME"
  content = "cname.vercel-dns.com"
}
