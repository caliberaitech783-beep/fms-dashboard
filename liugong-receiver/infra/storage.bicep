param storageAccountName string
param tableName string
param principalId string

resource account 'Microsoft.Storage/storageAccounts@2023-05-01' existing = {
  name: storageAccountName
}
resource tables 'Microsoft.Storage/storageAccounts/tableServices@2023-05-01' existing = {
  parent: account
  name: 'default'
}
resource table 'Microsoft.Storage/storageAccounts/tableServices/tables@2023-05-01' = {
  parent: tables
  name: tableName
}

// Storage Table Data Contributor, on this one table only.
var role = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3')
resource access 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(table.id, principalId, role)
  scope: table
  properties: { roleDefinitionId: role, principalId: principalId, principalType: 'ServicePrincipal' }
}
