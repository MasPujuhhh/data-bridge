import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Inject,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import type {
  AgentTaskCompleteRequest,
  DatabaseEngine,
  MigrationExecutionMode,
  MigrationProgressEvent,
  NormalizedSchema,
  SchemaInspectionOptions,
  SchemaMappingConfig,
} from '@databridge/contracts';
import {
  ControlPlaneService,
  type CreateCloneInput,
  type CreateConnectionInput,
  type CreateMigrationInput,
  type PreviewCloneInput,
  type TestDraftConnectionInput,
  type UpdateConnectionInput,
} from './control-plane.service.js';

@Controller()
export class ControlPlaneController {
  constructor(@Inject(ControlPlaneService) private readonly service: ControlPlaneService) {}

  @Get('health')
  public health() {
    return {
      ok: true,
      service: '@databridge/api',
      version: '0.1.0',
      timestamp: new Date().toISOString(),
    };
  }

  // ---- Projects ----

  @Get('projects')
  public listProjects() {
    return this.service.listProjects();
  }

  @Post('projects')
  public createProject(@Body() body: { name: string; description?: string }) {
    return this.service.createProject(body);
  }

  @Get('projects/:id')
  public getProject(@Param('id') id: string) {
    return this.service.getProject(id);
  }

  // ---- Connections ----

  @Get('projects/:projectId/connections')
  public listConnections(@Param('projectId') projectId: string) {
    return this.service.listConnections(projectId);
  }

  @Post('projects/:projectId/connections/test-draft')
  public testDraftConnection(
    @Param('projectId') projectId: string,
    @Body() body: TestDraftConnectionInput,
  ) {
    return this.service.testDraftConnection(projectId, body);
  }

  @Post('projects/:projectId/connections')
  public createConnection(
    @Param('projectId') projectId: string,
    @Body() body: CreateConnectionInput,
  ) {
    return this.service.createConnection(projectId, body);
  }

  @Patch('connections/:id')
  public updateConnection(@Param('id') id: string, @Body() body: UpdateConnectionInput) {
    return this.service.updateConnection(id, body);
  }

  @Delete('connections/:id')
  public deleteConnection(@Param('id') id: string) {
    return this.service.deleteConnection(id);
  }

  @Get('connections/:id/schema')
  public getConnectionSchema(@Param('id') id: string) {
    return this.service.getInspectedSchema(id);
  }

  @Post('projects/:projectId/connections/:connectionId/test')
  public enqueueTestConnection(
    @Param('projectId') projectId: string,
    @Param('connectionId') connectionId: string,
  ) {
    return this.service.enqueueTestConnection(projectId, connectionId);
  }

  @Post('projects/:projectId/connections/:connectionId/inspect')
  public enqueueInspectSchema(
    @Param('projectId') projectId: string,
    @Param('connectionId') connectionId: string,
    @Body() body?: SchemaInspectionOptions,
  ) {
    return this.service.enqueueInspectSchema(projectId, connectionId, body);
  }

  // ---- Schema Mapping & Migrations ----

  @Post('projects/:projectId/migrations/auto-map')
  public autoMap(
    @Body()
    body: {
      sourceSchema: NormalizedSchema;
      targetSchema: NormalizedSchema;
      caseInsensitive?: boolean;
      ignoredSourceTables?: readonly string[];
    },
  ) {
    return this.service.autoMapSchemas(body);
  }

  @Post('projects/:projectId/migrations/preview')
  public previewAndPlan(
    @Body()
    body: {
      sourceSchema: NormalizedSchema;
      targetSchema: NormalizedSchema;
      mapping: SchemaMappingConfig;
      mode?: MigrationExecutionMode;
      batchSize?: number;
    },
  ) {
    return this.service.previewAndPlan(body);
  }

  @Get('projects/:projectId/migrations')
  public listProjectMigrations(@Param('projectId') projectId: string) {
    return this.service.listMigrations(projectId);
  }

  @Post('projects/:projectId/migrations')
  public createMigration(
    @Param('projectId') projectId: string,
    @Body() body: CreateMigrationInput,
  ) {
    return this.service.createAndEnqueueMigration(projectId, body);
  }

  @Get('migrations')
  public listAllMigrations() {
    return this.service.listMigrations();
  }

  @Get('migrations/:id')
  public getMigration(@Param('id') id: string) {
    return this.service.getMigration(id);
  }

  // ---- Database Cloning ----

  @Post('projects/:projectId/clone/preview')
  public previewClone(
    @Param('projectId') projectId: string,
    @Body() body: PreviewCloneInput,
  ) {
    return this.service.previewClone(projectId, body);
  }

  @Post('projects/:projectId/clone')
  public createClone(
    @Param('projectId') projectId: string,
    @Body() body: CreateCloneInput,
  ) {
    return this.service.createAndEnqueueClone(projectId, body);
  }

  // ---- Agents ----

  @Get('agents')
  public listAgents() {
    return this.service.listAgents();
  }

  @Post('agents/register')
  public registerAgent(
    @Body()
    body: {
      name: string;
      version?: string;
      supportedEngines?: readonly DatabaseEngine[];
    },
  ) {
    return this.service.registerAgent(body);
  }

  @Post('agents/heartbeat')
  public agentHeartbeat(
    @Headers('authorization') authHeader: string | undefined,
    @Body() body?: { version?: string; supportedEngines?: readonly DatabaseEngine[] },
  ) {
    const agent = this.service.authenticateAgent(authHeader);
    return this.service.recordHeartbeat(agent, body);
  }

  @Post('agents/tasks/claim')
  public claimTask(@Headers('authorization') authHeader: string | undefined) {
    const agent = this.service.authenticateAgent(authHeader);
    return { task: this.service.claimTask(agent) };
  }

  @Post('agents/tasks/:taskId/progress')
  public reportProgress(
    @Headers('authorization') authHeader: string | undefined,
    @Param('taskId') taskId: string,
    @Body() body: MigrationProgressEvent,
  ) {
    const agent = this.service.authenticateAgent(authHeader);
    return this.service.reportTaskProgress(agent, taskId, body);
  }

  @Post('agents/tasks/:taskId/complete')
  public completeTask(
    @Headers('authorization') authHeader: string | undefined,
    @Param('taskId') taskId: string,
    @Body() body: AgentTaskCompleteRequest,
  ) {
    const agent = this.service.authenticateAgent(authHeader);
    return this.service.completeTask(agent, taskId, body);
  }

  @Get('tasks/:taskId')
  public getTask(@Param('taskId') taskId: string) {
    return this.service.getTaskStatus(taskId);
  }

  // ---- Audit Logs ----

  @Get('audit-logs')
  public listAuditLogs(@Query('limit') limit?: string) {
    const parsed = limit ? Math.min(500, Math.max(1, Number(limit) || 100)) : 100;
    return this.service.listAuditLogs(parsed);
  }
}
